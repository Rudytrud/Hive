import { NextResponse } from "next/server";
import { loadKeeperEnv, readiness, rpcUrls } from "@hive/config";
import { createKeeper, keeperKeypair } from "@hive/keeper/src/runner";
import { cronAuthorized, unauthorized } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

let runner: ReturnType<typeof createKeeper> | null = null;
let rpcIndex = 0;
/** Events of the current pass; one pass runs at a time per instance. */
let events: Array<Record<string, unknown>> = [];

/**
 * One keeper pass of the cycle state machine. Every step is idempotent and recorded before broadcast,
 * so a pass cut off by the function time limit resumes where it stopped on the next call.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return unauthorized();
  const env = loadKeeperEnv();
  const keeper = keeperKeypair(env);
  const ready = readiness(env);
  const urls = rpcUrls(env);
  if (ready.mode !== "live" || !env.DATABASE_URL || !keeper || urls.length === 0) {
    return NextResponse.json({ ok: false, idle: true, blockers: ready.blockers, database: !!env.DATABASE_URL, keypair: !!keeper }, { status: 503 });
  }
  events = [];
  runner ??= createKeeper(env, keeper, (event, data) => void events.push({ event, ...data }), { sleepCapMs: 5_000 });
  try {
    const out = await runner.tick(urls[rpcIndex % urls.length]);
    return NextResponse.json({ ok: true, outcome: JSON.parse(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v))), events: events.slice(-40) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    rpcIndex += 1;
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message.slice(0, 800) : String(err), events: events.slice(-40) }, { status: 500 });
  }
}
export const POST = GET;
