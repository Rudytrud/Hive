import { createServer } from "node:http";
import pino from "pino";
import { DEFAULT_RANKING_CONFIG } from "@hive/ranking";
import { loadKeeperEnv, readiness, rpcUrls } from "@hive/config";
import { createKeeper, keeperKeypair } from "./runner";

const log = pino({ name: "keeper" });
const env = loadKeeperEnv();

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
  const keeper = keeperKeypair(env);
  // Legacy program keeper: idle unless the hive-vault program is configured (the mainnet launch has none).
  if (ready.mode !== "live" || !env.NEXT_PUBLIC_HIVE_PROGRAM_ID || !env.DATABASE_URL || !keeper) {
    log.warn({ blockers: ready.blockers, database: !!env.DATABASE_URL, keypair: !!keeper }, "Keeper idle: protocol is not live or keeper credentials are missing.");
    health.lastOutcome = "idle";
    return void setInterval(() => (health.lastTickAt = Date.now()), 10_000);
  }
  log.info({ keeper: keeper.publicKey.toBase58(), dryRun: env.KEEPER_DRY_RUN }, "keeper starting");
  const runner = createKeeper(env, keeper, (event, data) => log.info({ event, ...data }));
  if (runner.ranking.minRealBuyers !== DEFAULT_RANKING_CONFIG.minRealBuyers || runner.ranking.minAgeSlots !== DEFAULT_RANKING_CONFIG.minAgeSlots) {
    log.warn({ minRealBuyers: runner.ranking.minRealBuyers, minAgeSlots: runner.ranking.minAgeSlots }, "ranking thresholds overridden (devnet testing only)");
  }
  let rpcIndex = 0;
  for (;;) {
    try {
      const out = await runner.tick(urls[rpcIndex % urls.length]);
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
