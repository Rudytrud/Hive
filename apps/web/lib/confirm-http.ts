import type { Connection } from "@solana/web3.js";

/**
 * Confirms a signature by polling getSignatureStatuses. web3.js confirmTransaction
 * opens a websocket, which the same-origin /api/rpc proxy does not serve.
 */
export async function confirmByPolling(connection: Connection, signature: string, lastValidBlockHeight: number): Promise<{ value: { err: unknown } }> {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = value[0];
    if (status && (status.err || status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      return { value: { err: status.err } };
    }
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
      throw new Error("The transaction expired before it confirmed.");
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
}
