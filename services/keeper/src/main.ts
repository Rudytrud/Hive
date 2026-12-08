import { createServer } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { and, eq, sql } from "drizzle-orm";
import pino from "pino";
import { loadKeeperEnv, readiness, rpcUrls } from "@hive/config";
import { createDb, cycles, eligibilityRecords, keeperExecutions, rankingSnapshots, type Database } from "@hive/database";
import { DEFAULT_RANKING_CONFIG, STRATEGY_ID, type RankingConfig, type RankingResult, type Snapshot } from "@hive/ranking";
import { DEFAULT_ALLOCATION, type CycleState } from "@hive/shared";
import { SolanaChainClient } from "./chain";
import { expBackoff, tick, type Deps, type Execution, type Store } from "./index";

const log = pino({ name: "keeper" });
const env = loadKeeperEnv();
const WINDOW_SLOTS = 216_000; // about 24 hours

class DrizzleStore implements Store {
  constructor(private db: Database) {}
  async getExecution(cycleId: number, step: string): Promise<Execution | null> {
    const [r] = await this.db.select().from(keeperExecutions).where(and(eq(keeperExecutions.cycleId, cycleId), eq(keeperExecutions.step, step)));
    return r ? { cycleId, step, status: r.status as Execution["status"], signature: r.signature, attempts: r.attempts, error: r.error } : null;
  }
  async putExecution(e: Execution) {
    const set = { status: e.status, signature: e.signature, attempts: e.attempts, error: e.error, updatedAt: new Date() };
    await this.db.insert(keeperExecutions).values({ cycleId: e.cycleId, step: e.step, ...set }).onConflictDoUpdate({ target: [keeperExecutions.cycleId, keeperExecutions.step], set });
  }
  async saveSnapshot(cycleId: number, canonicalJson: string, result: RankingResult, config: RankingConfig) {
    const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
    await this.db.transaction(async (trx) => {
      await trx.insert(cycles).values({ id: cycleId, state: "ranking" }).onConflictDoNothing();
      await trx.insert(rankingSnapshots).values({ cycleId, strategy: result.strategy, hash: result.snapshotHash, canonicalJson, config: json(config), result: json(result) }).onConflictDoNothing();
      for (const t of result.ranked) {
        await trx.insert(eligibilityRecords).values({ cycleId, mint: t.mint, eligible: t.eligible, reason: t.reason, realBuyers: t.realBuyers, volume: t.volume, score: t.score, rank: t.rank, selected: result.targets.includes(t.mint) }).onConflictDoNothing();
      }
    });
  }
  async getSnapshot(cycleId: number) {
    const [r] = await this.db.select().from(rankingSnapshots).where(eq(rankingSnapshots.cycleId, cycleId));
    return r ? { canonicalJson: r.canonicalJson, result: r.result as RankingResult } : null;
  }
  async setCycleState(cycleId: number, state: CycleState, failure?: string) {
    await this.db.insert(cycles).values({ id: cycleId, state, failure: failure ?? null }).onConflictDoUpdate({ target: cycles.id, set: { state, failure: failure ?? null } });
  }
}

/** Builds the ranking input from indexed trades. Everything in it can be recomputed from the chain. */
async function buildSnapshot(db: Database, hiveMint: string, takenAtSlot: number, excluded: string[]): Promise<Snapshot> {
  const windowStartSlot = Math.max(0, takenAtSlot - WINDOW_SLOTS);
  const res = (await db.execute(sql`
    select t.mint, t.quote_mint, t.depth, t.mayhem, t.creator, t.created_slot,
      coalesce((select max(slot) from hive.trades x where x.mint = t.mint), 0) as last_slot,
      coalesce((select json_agg(json_build_object('wallet', f.wallet, 'bought', f.bought::text, 'sold', f.sold::text)) from (
        select wallet, sum(case when is_buy then quote_amount else 0 end) as bought, sum(case when is_buy then 0 else quote_amount end) as sold
        from hive.trades tr where tr.mint = t.mint and tr.slot > ${windowStartSlot} and tr.slot <= ${takenAtSlot}
          and tr.wallet not in (${sql.join(excluded.map((w) => sql`${w}`), sql`, `)}) group by wallet) f), '[]'::json) as flows
    from hive.tokens t where t.quote_mint = ${hiveMint} and t.pairing_verified_at is not null`)) as unknown as Array<Record<string, unknown>>;
  return {
    version: 1,
    strategy: STRATEGY_ID,
    hiveMint,
    takenAtSlot,
    windowStartSlot,
    tokens: res.map((r) => ({ mint: String(r.mint), quoteMint: String(r.quote_mint), depth: Number(r.depth), mayhem: Boolean(r.mayhem), creator: String(r.creator), createdAtSlot: Number(r.created_slot), lastIndexedSlot: Number(r.last_slot), flows: r.flows as Snapshot["tokens"][number]["flows"] })),
  };
}

async function alert(text: string) {
  if (!env.ALERT_WEBHOOK_URL) return;
  await fetch(env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, content: text }) }).catch(() => {});
}

const health = { startedAt: Date.now(), lastTickAt: 0, lastOutcome: "starting", consecutiveFailures: 0 };
createServer((req, res) => {
  const stale = Date.now() - health.lastTickAt > env.KEEPER_POLL_SECONDS * 5000;
  const ok = req.url === "/health" && !(health.lastTickAt > 0 && stale) && health.consecutiveFailures < 5;
  res.writeHead(ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify({ ok, ...health }));
}).listen(env.HEALTH_PORT, "0.0.0.0");

async function main() {
  const ready = readiness(env);
  const urls = rpcUrls(env);
  if (ready.mode !== "live" || !env.DATABASE_URL || !env.KEEPER_KEYPAIR_PATH) {
    log.warn({ blockers: ready.blockers, database: !!env.DATABASE_URL, keypair: !!env.KEEPER_KEYPAIR_PATH }, "Keeper idle: protocol is not live or keeper credentials are missing.");
    health.lastOutcome = "idle";
    return void setInterval(() => (health.lastTickAt = Date.now()), 10_000);
  }
  const db = createDb(env.DATABASE_URL);
  const keeper = SolanaChainClient.loadKeypair(env.KEEPER_KEYPAIR_PATH);
  log.info({ keeper: keeper.publicKey.toBase58(), dryRun: env.KEEPER_DRY_RUN }, "keeper starting");
  let rpcIndex = 0;
  const ranking: RankingConfig = {
    ...DEFAULT_RANKING_CONFIG,
    ...(env.RANKING_MIN_REAL_BUYERS !== undefined ? { minRealBuyers: env.RANKING_MIN_REAL_BUYERS } : {}),
    ...(env.RANKING_MIN_AGE_SLOTS !== undefined ? { minAgeSlots: env.RANKING_MIN_AGE_SLOTS } : {}),
  };
  if (ranking.minRealBuyers !== DEFAULT_RANKING_CONFIG.minRealBuyers || ranking.minAgeSlots !== DEFAULT_RANKING_CONFIG.minAgeSlots) {
    log.warn({ minRealBuyers: ranking.minRealBuyers, minAgeSlots: ranking.minAgeSlots }, "ranking thresholds overridden (devnet testing only)");
  }

  for (;;) {
    const chain = new SolanaChainClient(urls[rpcIndex % urls.length], new PublicKey(env.NEXT_PUBLIC_HIVE_PROGRAM_ID!), new PublicKey(env.NEXT_PUBLIC_HIVE_MINT!), keeper, Math.ceil(env.MAX_SLIPPAGE_BPS / 100), env.KEEPER_LOOKUP_TABLE ? new PublicKey(env.KEEPER_LOOKUP_TABLE) : undefined);
    const deps: Deps = {
      chain,
      store: new DrizzleStore(db),
      config: { dryRun: env.KEEPER_DRY_RUN, minVaultLamports: env.CYCLE_MIN_VAULT_LAMPORTS, minIntervalSeconds: env.CYCLE_MIN_INTERVAL_SECONDS, maxSpendLamports: env.CYCLE_MAX_SPEND_LAMPORTS, allocation: DEFAULT_ALLOCATION, ranking, maxAttempts: 5, backoffMs: expBackoff() },
      // The vault's own buybacks and the keeper are not "real buyers": counting them would let a target's
      // buyback raise its own rank next cycle.
      buildSnapshot: (slot) => buildSnapshot(db, env.NEXT_PUBLIC_HIVE_MINT!, slot, [chain.vaultPda.toBase58(), keeper.publicKey.toBase58()]),
      log: (event, data) => log.info({ event, ...data }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    };
    try {
      const out = await tick(deps);
      health.lastOutcome = out.kind;
      health.consecutiveFailures = 0;
      if (out.kind === "completed") log.info({ cycleId: out.cycleId, targets: out.targets }, "cycle completed");
    } catch (err) {
      health.consecutiveFailures += 1;
      rpcIndex += 1; // next RPC on the following pass
      const message = err instanceof Error ? err.message : String(err);
      health.lastOutcome = `failed: ${message}`;
      log.error({ err: message, failures: health.consecutiveFailures }, "tick failed");
      if (health.consecutiveFailures === 1 || health.consecutiveFailures % 10 === 0) await alert(`Hive keeper failure #${health.consecutiveFailures}: ${message}`);
    }
    health.lastTickAt = Date.now();
    await new Promise((r) => setTimeout(r, env.KEEPER_POLL_SECONDS * 1000 * Math.min(8, 2 ** Math.min(health.consecutiveFailures, 3))));
  }
}
void main();
