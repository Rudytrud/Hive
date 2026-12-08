import type { Connection } from "@solana/web3.js";

/**
 * Confirms a transaction by polling over HTTP (getSignatureStatuses), resending while it can still land.
 * web3.js confirmTransaction needs a websocket, which many RPC endpoints and proxies do not offer.
 */
export async function confirmByPolling(conn: Connection, signature: string, lastValidBlockHeight: number, raw?: Uint8Array): Promise<{ err: unknown }> {
  for (let i = 0; ; i++) {
    const { value } = await conn.getSignatureStatuses([signature], { searchTransactionHistory: false });
    const s = value[0];
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { err: s.err };
    if (s?.err) return { err: s.err };
    if ((await conn.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error(`Signature ${signature} has expired: block height exceeded.`);
    if (raw && i % 5 === 4) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1000));
  }
}
