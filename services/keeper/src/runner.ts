import { PublicKey, type Keypair } from "@solana/web3.js";
import { and, eq, sql } from "drizzle-orm";
import type { KeeperEnv } from "@hive/config";
import { createDb, cycles, eligibilityRecords, keeperExecutions, rankingSnapshots, type Database } from "@hive/database";
import { DEFAULT_RANKING_CONFIG, STRATEGY_ID, type RankingConfig, type RankingResult, type Snapshot } from "@hive/ranking";
import { DEFAULT_ALLOCATION, type CycleState } from "@hive/shared";
import { SolanaChainClient } from "./chain";
import { expBackoff, tick, type Deps, type Execution, type Store, type TickOutcome } from "./index";

const WINDOW_SLOTS = 216_000; // about 24 hours

export class DrizzleStore implements Store {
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
  async discardSelection(cycleId: number) {
    await this.db.transaction(async (trx) => {
      await trx.delete(eligibilityRecords).where(eq(eligibilityRecords.cycleId, cycleId));
      await trx.delete(rankingSnapshots).where(eq(rankingSnapshots.cycleId, cycleId));
      await trx.delete(keeperExecutions).where(and(eq(keeperExecutions.cycleId, cycleId), eq(keeperExecutions.step, "commit")));
    });
  }
  async setCycleState(cycleId: number, state: CycleState, failure?: string) {
    await this.db.insert(cycles).values({ id: cycleId, state, failure: failure ?? null }).onConflictDoUpdate({ target: cycles.id, set: { state, failure: failure ?? null } });
  }
}

/** Builds the ranking input from indexed trades. Everything in it can be recomputed from the chain. */
export async function buildSnapshot(db: Database, hiveMint: string, takenAtSlot: number, excluded: string[]): Promise<Snapshot> {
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

/** The keeper's key: a keypair file (long-running host) or KEEPER_SECRET_KEY, a JSON byte array (hosted cron). */
export function keeperKeypair(env: KeeperEnv): Keypair | null {
  if (env.KEEPER_KEYPAIR_PATH) return SolanaChainClient.loadKeypair(env.KEEPER_KEYPAIR_PATH);
  if (env.KEEPER_SECRET_KEY) return SolanaChainClient.keypairFromJson(env.KEEPER_SECRET_KEY);
  return null;
}

export function rankingConfig(env: KeeperEnv): RankingConfig {
  return {
    ...DEFAULT_RANKING_CONFIG,
    ...(env.RANKING_MIN_REAL_BUYERS !== undefined ? { minRealBuyers: env.RANKING_MIN_REAL_BUYERS } : {}),
    ...(env.RANKING_MIN_AGE_SLOTS !== undefined ? { minAgeSlots: env.RANKING_MIN_AGE_SLOTS } : {}),
  };
}

/**
 * One keeper: `tick(rpcUrl)` runs a single pass of the cycle state machine (idempotent per step, so a pass cut
 * short resumes on the next one). main.ts loops it; the hosted deployment calls it from a cron-triggered route.
 */
export function createKeeper(env: KeeperEnv, keeper: Keypair, log: (event: string, data?: Record<string, unknown>) => void, options: { maxAttempts?: number; sleepCapMs?: number } = {}) {
  const db = createDb(env.DATABASE_URL!);
  const ranking = rankingConfig(env);
  return {
    db,
    ranking,
    async tick(rpcUrl: string): Promise<TickOutcome> {
      const chain = new SolanaChainClient(rpcUrl, new PublicKey(env.NEXT_PUBLIC_HIVE_PROGRAM_ID!), new PublicKey(env.NEXT_PUBLIC_HIVE_MINT!), keeper, Math.ceil(env.MAX_SLIPPAGE_BPS / 100), env.KEEPER_LOOKUP_TABLE ? new PublicKey(env.KEEPER_LOOKUP_TABLE) : undefined);
      const cap = options.sleepCapMs ?? Infinity;
      const deps: Deps = {
        chain,
        store: new DrizzleStore(db),
        config: { dryRun: env.KEEPER_DRY_RUN, minVaultLamports: env.CYCLE_MIN_VAULT_LAMPORTS, minIntervalSeconds: env.CYCLE_MIN_INTERVAL_SECONDS, maxSpendLamports: env.CYCLE_MAX_SPEND_LAMPORTS, allocation: DEFAULT_ALLOCATION, ranking, maxAttempts: options.maxAttempts ?? 5, backoffMs: expBackoff() },
        // The vault's own buybacks and the keeper are not "real buyers": counting them would let a target's
        // buyback raise its own rank next cycle.
        buildSnapshot: (slot) => buildSnapshot(db, env.NEXT_PUBLIC_HIVE_MINT!, slot, [chain.vaultPda.toBase58(), keeper.publicKey.toBase58()]),
        log,
        hiveMint: env.NEXT_PUBLIC_HIVE_MINT!,
        sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, cap))),
      };
      return tick(deps);
    },
  };
}
