/**
 * OPT-IN HELPER. Builds the transaction that makes $HIVE's creator route 100% of $HIVE's Pump.fun creator fees to the Hive
 * fee wallet (HIVE_FEE_WALLET, a plain wallet; no program). It has two modes and nothing else:
 *
 *   build (any cluster, default): prints the UNSIGNED transaction (base64) for the creator wallet to sign elsewhere.
 *     I_AM_THE_CREATOR=<creator wallet address> SOLANA_RPC_URL=... HIVE_MINT=... HIVE_FEE_WALLET=... \
 *       pnpm exec tsx scripts/hive-fee-share.ts
 *   sign-devnet (devnet tests only): signs and sends with a throwaway keypair file, and only if that key is exactly the
 *     creator of $HIVE on the curve (or its fee-sharing admin). Refuses any other cluster or key.
 *     CREATOR_KEYPAIR=path/to/throwaway.json ... pnpm exec tsx scripts/hive-fee-share.ts --sign-devnet
 *
 * It never signs with anything but the creator's own key. The mainnet creator wallet (73koKS...hZMw) is a public address
 * in the config; this script never loads or signs with it.
 */
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, TransactionMessage, ComputeBudgetProgram, VersionedTransaction } from "@solana/web3.js";
import { GENESIS_HASHES, networkOf, waitForSignature } from "../lib/genesis";
import { buildHiveFeeShareInstructions, hiveFeeStatus } from "../lib/hive-mint";

const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();

async function main() {
  const signDevnet = process.argv.includes("--sign-devnet");
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  const net = networkOf(await connection.getGenesisHash());
  const hive = new PublicKey(need("HIVE_MINT"));
  const vault = new PublicKey(process.env.HIVE_FEE_WALLET ?? need("NEXT_PUBLIC_HIVE_FEE_WALLET")); // the fee wallet

  let creator: PublicKey;
  let keypair: Keypair | undefined;
  if (signDevnet) {
    if ((await connection.getGenesisHash()) !== GENESIS_HASHES.devnet) throw new Error("--sign-devnet refuses to run anywhere but devnet.");
    keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("CREATOR_KEYPAIR"), "utf8"))));
    creator = keypair.publicKey;
  } else {
    creator = new PublicKey(need("I_AM_THE_CREATOR"));
  }
  const status = await hiveFeeStatus(connection, hive, vault);
  console.log(`network ${net}  $HIVE ${hive.toBase58()}  creator wallet ${creator.toBase58()}  fee wallet ${vault.toBase58()}\ncurrent: ${status.state}: ${status.detail}`);
  const ixs = await buildHiveFeeShareInstructions(connection, hive, creator, vault); // throws unless creator is really $HIVE's creator/admin
  if (ixs.length === 0) return console.log("Nothing to do: fee sharing already goes 100% to the fee wallet.");
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ...ixs] }).compileToV0Message());
  const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
  if (sim.value.err) throw new Error(`Simulation failed, nothing built for signing: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-4).join(" | ")}`);
  if (!keypair) {
    console.log(`\nUnsigned transaction (base64), valid until block height ${lastValidBlockHeight}. Only ${creator.toBase58()} can sign it:\n${Buffer.from(tx.serialize()).toString("base64")}`);
    return;
  }
  tx.sign([keypair]);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  const outcome = await waitForSignature(connection, { signature, lastValidBlockHeight });
  console.log(`fee-share ${outcome}: https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  if (outcome !== "landed") process.exitCode = 1;
  const after = await hiveFeeStatus(connection, hive, vault);
  console.log(`now: ${after.state}: ${after.detail}`);
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
