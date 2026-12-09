import { NextResponse } from "next/server";
import { Connection } from "@solana/web3.js";
import { feeWallet, loadKeeperEnv, rpcUrls } from "@hive/config";
import { getDb } from "@hive/database";
import { rankingConfig } from "@hive/keeper/src/runner";
import { burnRanking } from "@/lib/burn-ranking";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Read-only input for /admin/burn: the current top-3 ranking with the reasons, and the launchpad coins whose fees may be
 * claimable. Public data (all of it is derived from on-chain trades), so no auth: it signs and spends nothing.
 */
export async function GET() {
  const env = loadKeeperEnv();
  const wallet = feeWallet(env);
  const db = getDb();
  const urls = rpcUrls(env);
  if (!env.NEXT_PUBLIC_HIVE_MINT || !wallet) return NextResponse.json({ available: false, reason: "NEXT_PUBLIC_HIVE_MINT or the fee wallet is not configured." }, { status: 503 });
  if (!db || !urls.length) return NextResponse.json({ available: false, reason: "No index (DATABASE_URL) or RPC: no coin can be ranked, so the top-3 half is not spent." }, { status: 503 });
  try {
    const slot = await new Connection(urls[0], "confirmed").getSlot("confirmed");
    const r = await burnRanking(db, env.NEXT_PUBLIC_HIVE_MINT, slot, wallet, rankingConfig(env));
    const { canonicalJson: _omit, ...body } = r;
    return NextResponse.json({ available: true, ...body }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ available: false, reason: `The index could not be read: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}` }, { status: 503 });
  }
}
