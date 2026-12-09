import "server-only";
import { getDb } from "@hive/database";
import * as q from "@hive/database";
import { env } from "./env";
import { isLive } from "./server-status";

/**
 * Every read goes through here. Three outcomes, and pages show each honestly:
 *   "prelaunch"  nothing exists yet, show zeros and empty states
 *   "ok"         indexed data
 *   "error"      the index could not be read; say so instead of showing stale or invented numbers
 */
export type Loaded<T> = { state: "prelaunch" } | { state: "ok"; data: T } | { state: "error"; message: string };

async function load<T>(fn: (db: NonNullable<ReturnType<typeof getDb>>, hiveMint: string) => Promise<T>): Promise<Loaded<T>> {
  const db = getDb();
  if (!isLive || !env.NEXT_PUBLIC_HIVE_MINT || !db) return { state: "prelaunch" };
  try {
    return { state: "ok", data: await fn(db, env.NEXT_PUBLIC_HIVE_MINT) };
  } catch (err) {
    console.error("[data]", err instanceof Error ? err.message : err);
    return { state: "error", message: "The index is not responding. On-chain data is unaffected; try again shortly." };
  }
}

export const getStats = () => load((db, hive) => q.getStats(db, hive));
export const listTokens = (opts: Parameters<typeof q.listTokens>[2] = {}) => load((db, hive) => q.listTokens(db, hive, opts));
export const getToken = (mint: string) => load((db, hive) => q.getToken(db, hive, mint));
export const listCycles = (limit?: number) => load((db) => q.listCycles(db, limit));
export const getSnapshot = (cycleId: number) => load((db) => q.getSnapshot(db, cycleId));
export const listActivity = (opts: Parameters<typeof q.listActivity>[1] = {}) => load((db) => q.listActivity(db, opts));
export const getTreasuryTotals = () => load((db) => q.getTreasuryTotals(db));

/** Vault balance straight from the chain, so the treasury page does not depend on the index. */
export async function getVaultLamports(): Promise<bigint | null> {
  const rpc = process.env.SOLANA_RPC_URL || env.NEXT_PUBLIC_SOLANA_RPC_URL;
  if (!isLive || !rpc || !env.NEXT_PUBLIC_TREASURY_PDA) return null;
  try {
    const res = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [env.NEXT_PUBLIC_TREASURY_PDA, { commitment: "confirmed" }] }),
      next: { revalidate: 15 },
    });
    const json = (await res.json()) as { result?: { value?: number } };
    return typeof json.result?.value === "number" ? BigInt(json.result.value) : null;
  } catch {
    return null;
  }
}
