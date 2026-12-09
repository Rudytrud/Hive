import { NextResponse } from "next/server";
import { allowRpc, assessRpcBody, clientIp } from "@/lib/rpc-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Browser RPC. Forwards one allowlisted JSON-RPC call to SOLANA_RPC_URL.
 * The upstream URL is never written into the response or the client bundle.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const verdict = assessRpcBody(raw);
  if (!verdict.ok) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: verdict.error } }, { status: verdict.status });
  }
  if (!allowRpc(clientIp(req.headers), Date.now())) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32005, message: "Too many RPC requests." } }, { status: 429 });
  }
  const upstream = process.env.SOLANA_RPC_URL;
  if (!upstream) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "No Solana RPC is configured." } }, { status: 503 });
  }
  try {
    const res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: raw,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.ok ? 200 : 502,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: "The Solana RPC could not be reached." } }, { status: 502 });
  }
}
