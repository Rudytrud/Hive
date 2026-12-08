import pino from "pino";
import { loadServerEnv, rpcUrls } from "@hive/config";
import { createIndexer } from "./runner";

/**
 * Indexer process. The chain is the source of truth: every row is derived from an
 * account or a confirmed transaction, inserts are keyed by signature so replays are
 * harmless, and a per-stream checkpoint lets it resume after downtime.
 */
const log = pino({ name: "indexer" });
const env = loadServerEnv();
const urls = rpcUrls(env);
if (!env.DATABASE_URL || urls.length === 0 || !env.NEXT_PUBLIC_HIVE_MINT) {
  log.warn("Indexer idle: DATABASE_URL, an RPC URL and NEXT_PUBLIC_HIVE_MINT are all required.");
  setInterval(() => {}, 1 << 30);
} else {
  void loop();
}

async function loop() {
  const indexer = createIndexer(env.DATABASE_URL!, urls, env.NEXT_PUBLIC_HIVE_MINT!, env.NEXT_PUBLIC_HIVE_PROGRAM_ID, env.NEXT_PUBLIC_TREASURY_PDA);
  let failures = 0;
  for (;;) {
    try {
      await indexer.pass();
      failures = 0;
      await new Promise((r) => setTimeout(r, 15_000));
    } catch (err) {
      failures += 1;
      indexer.rotateRpc(); // rotate to the next RPC on any failure
      const wait = Math.min(120_000, 2_000 * 2 ** Math.min(failures, 6));
      log.error({ err: err instanceof Error ? err.message : String(err), failures, wait }, "indexer pass failed, backing off");
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
