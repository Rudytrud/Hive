import { NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { getDb, launchAttempts, markets, tokenMetadata, tokens } from "@hive/database";
import { isBase58Address } from "@hive/shared";
import { env } from "@/lib/env";
import { isLive } from "@/lib/server-status";
import { verifyHivePairing } from "@/lib/verify-curve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({
  mint: z.string().refine(isBase58Address),
  signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/),
  name: z.string().max(32),
  symbol: z.string().max(10),
  uri: z.string().url().max(300),
  image: z.string().url().max(300).optional(),
});
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/** Indexes a new coin only after reading its curve on-chain. Safe to call twice for the same mint. */
export async function POST(req: Request) {
  if (!isLive || !env.NEXT_PUBLIC_HIVE_MINT) return fail(403, "Launching is disabled until Hive is configured.");
  const rpc = process.env.SOLANA_RPC_URL || env.NEXT_PUBLIC_SOLANA_RPC_URL;
  const db = getDb();
  if (!rpc || !db) return fail(503, "The index is not configured on this deployment.");
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, "The confirmation request is malformed.");
  const p = parsed.data;

  try {
    const connection = new Connection(rpc, "confirmed");
    const tx = await connection.getTransaction(p.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx) return fail(409, "That transaction is not confirmed yet. Wait a few seconds and try again.");
    if (tx.meta?.err) return fail(422, "That transaction failed on-chain, so no token was created.");
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).keySegments().flat().map((k) => k.toBase58());
    if (!keys.includes(p.mint)) return fail(422, "That transaction does not involve this mint.");

    const mint = new PublicKey(p.mint);
    const check = await verifyHivePairing(connection, mint, new PublicKey(env.NEXT_PUBLIC_HIVE_MINT));
    if (!check.ok) return fail(422, check.reason ?? "This coin is not paired to $HIVE.");
    const mintInfo = await connection.getAccountInfo(mint, "confirmed");
    const when = new Date((tx.blockTime ?? Math.floor(Date.now() / 1000)) * 1000);

    await db.transaction(async (trx) => {
      await trx
        .insert(tokens)
        .values({ mint: p.mint, quoteMint: env.NEXT_PUBLIC_HIVE_MINT!, depth: 1, mayhem: false, creator: check.creator!, bondingCurve: check.bondingCurve, tokenProgram: mintInfo?.owner.toBase58() ?? "", decimals: 6, createdSignature: p.signature, createdSlot: tx.slot, createdAt: when, launchedViaHive: true, pairingVerifiedAt: new Date() })
        .onConflictDoNothing();
      await trx.insert(tokenMetadata).values({ mint: p.mint, name: p.name, symbol: p.symbol, uri: p.uri, image: p.image }).onConflictDoNothing();
      await trx.insert(markets).values({ mint: p.mint, venue: "curve", updatedSlot: tx.slot }).onConflictDoNothing();
      await trx.insert(launchAttempts).values({ mint: p.mint, creator: check.creator!, metadataUri: p.uri, status: "confirmed", signature: p.signature }).onConflictDoNothing();
    });
    return NextResponse.json({ ok: true, mint: p.mint });
  } catch (err) {
    console.error("[launch/confirm]", err instanceof Error ? err.message : err);
    return fail(502, "The token was created, but indexing it failed. It will be picked up by the indexer shortly.");
  }
}
