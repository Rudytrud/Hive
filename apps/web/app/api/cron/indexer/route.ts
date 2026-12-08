import { NextResponse } from "next/server";
import { loadServerEnv, rpcUrls } from "@hive/config";
import { createIndexer } from "@hive/indexer/src/runner";
import { cronAuthorized, unauthorized } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

let indexer: ReturnType<typeof createIndexer> | null = null;

/** One indexer pass (discover, trades, vault events, deposits). Called every minute by the scheduler. */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return unauthorized();
  const env = loadServerEnv();
  const urls = rpcUrls(env);
  if (!env.DATABASE_URL || urls.length === 0 || !env.NEXT_PUBLIC_HIVE_MINT) return NextResponse.json({ ok: false, idle: "DATABASE_URL, an RPC URL and NEXT_PUBLIC_HIVE_MINT are required" }, { status: 503 });
  indexer ??= createIndexer(env.DATABASE_URL, urls, env.NEXT_PUBLIC_HIVE_MINT, env.NEXT_PUBLIC_HIVE_PROGRAM_ID, env.NEXT_PUBLIC_TREASURY_PDA);
  const started = Date.now();
  try {
    await indexer.pass();
    return NextResponse.json({ ok: true, ms: Date.now() - started });
  } catch (err) {
    indexer.rotateRpc();
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message.slice(0, 500) : String(err) }, { status: 500 });
  }
}
export const POST = GET;
