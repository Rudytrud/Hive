/**
 * Devnet: routes the test $HIVE's creator fees to the Hive vault, the way README "Going live" step 1 asks
 * for on mainnet: create Pump's fee-sharing config for the mint, then set the vault PDA as the only
 * shareholder (100%). Run by the coin's creator wallet. Refuses any cluster but devnet.
 *   HIVE_DEVNET_RPC=... HIVE_PROGRAM_ID=... HIVE_WALLET=path pnpm --filter @hive/keeper exec tsx scripts/devnet-fee-sharing.ts
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { feeSharingConfigPda, OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { ComputeBudgetProgram, Connection, PublicKey, TransactionMessage, VersionedTransaction, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { SolanaChainClient } from "../src/chain";
import { confirmByPolling } from "../src/confirm";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const env = (n: string) => process.env[n] ?? (() => { throw new Error(`${n} is not set`); })();
const here = dirname(fileURLToPath(import.meta.url));

async function send(conn: Connection, payer: Keypair, ixs: TransactionInstruction[]) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const t = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs] }).compileToV0Message());
  t.sign([payer]);
  const sim = await conn.simulateTransaction(t, { commitment: "confirmed" });
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}\n  ${(sim.value.logs ?? []).slice(-8).join("\n  ")}`);
  const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true });
  await confirmByPolling(conn, sig, lastValidBlockHeight);
  return sig;
}

async function main() {
  const conn = new Connection(env("HIVE_DEVNET_RPC"), "confirmed");
  if ((await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("This RPC is not Solana devnet. Refusing to run.");
  const wallet = SolanaChainClient.loadKeypair(env("HIVE_WALLET"));
  const program = new PublicKey(env("HIVE_PROGRAM_ID"));
  const vault = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], program)[0];
  const state = JSON.parse(readFileSync(join(here, "../../../scripts/devnet/.state.json"), "utf8"));
  const mint = new PublicKey(state.hiveMint);
  const sdk = new OnlinePumpSdk(conn);
  const configPda = feeSharingConfigPda(mint);
  if (!(await conn.getAccountInfo(configPda))) {
    const ix = await PUMP_SDK.createFeeSharingConfig({ creator: wallet.publicKey, mint, pool: null });
    console.log(`fee-sharing config created ${await send(conn, wallet, [ix])}`);
  }
  const cfg = PUMP_SDK.decodeSharingConfig((await conn.getAccountInfo(configPda))!);
  const current = cfg.shareholders.map((s: { address: PublicKey }) => s.address);
  if (current.length === 1 && current[0].equals(vault)) {
    console.log(`creator fees already go 100% to the vault ${vault.toBase58()}`);
    return;
  }
  const ix = await PUMP_SDK.updateFeeShares({ authority: wallet.publicKey, mint, currentShareholders: current, newShareholders: [{ address: vault, shareBps: 10_000 }] });
  console.log(`creator fees now go 100% to the vault ${vault.toBase58()}: ${await send(conn, wallet, [ix])}`);
  void sdk;
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
