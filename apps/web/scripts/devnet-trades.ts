/**
 * DEVNET ONLY test helper: a throwaway wallet buys coins so creator fees accrue and the ranking has real buyers.
 * Each trade is one Pump multi-hop buy from SOL (SOL -> $HIVE, or SOL -> $HIVE -> coin).
 *   SOLANA_RPC_URL=<devnet> TRADER_KEYPAIR=keys/throwaway.json HIVE_MINT=<$HIVE> TRADES='[["<mint>",0.02],...]' \
 *   pnpm exec tsx scripts/devnet-trades.ts
 */
import { readFileSync } from "node:fs";
import { OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import BN from "bn.js";
import { GENESIS_HASHES, waitForSignature, base58 } from "../lib/genesis";

const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();

async function main() {
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  if ((await connection.getGenesisHash()) !== GENESIS_HASHES.devnet) throw new Error("devnet only. Refusing to run.");
  const trader = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("TRADER_KEYPAIR"), "utf8"))));
  const hive = new PublicKey(need("HIVE_MINT"));
  const sdk = new OnlinePumpSdk(connection);
  console.log(`trader ${trader.publicKey.toBase58()}`);
  for (const [mint, sol] of JSON.parse(need("TRADES")) as [string, number][]) {
    const m = new PublicKey(mint);
    const path = m.equals(hive) ? [NATIVE_MINT, hive] : [NATIVE_MINT, hive, m];
    const hops = await sdk.resolveMultiHopRoute(path, "buy");
    const amountIn = new BN(Math.round(sol * 1e9));
    const out = await sdk.simulateMultiHopSwap({ user: trader.publicKey, hops, side: "buy", amountIn });
    const ixs = await PUMP_SDK.multiHopSwapInstructions({ user: trader.publicKey, hops, side: "buy", amountIn, minAmountOut: out.muln(90).divn(100) });
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: trader.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs] }).compileToV0Message());
    tx.sign([trader]);
    const signature = base58(tx.signatures[0]);
    await connection.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
    const r = await waitForSignature(connection, { signature, lastValidBlockHeight });
    console.log(`buy ${mint} with ${sol} SOL (${r}): https://explorer.solana.com/tx/${signature}?cluster=devnet`);
    if (r !== "landed") throw new Error("trade failed");
  }
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
