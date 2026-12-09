/**
 * DEVNET ONLY test fixture: creates a stand-in $HIVE the way Proxima would, OUTSIDE genesis: a normal SOL-quoted Pump.fun
 * coin created by a throwaway creator key, with a dev buy. Genesis then treats it as an existing $HIVE.
 *   SOLANA_RPC_URL=<devnet> CREATOR_KEYPAIR=keys/throwaway.json [DEV_BUY_SOL=0.2] pnpm exec tsx scripts/devnet-standin-hive.ts
 */
import { readFileSync } from "node:fs";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { GENESIS_HASHES, waitForSignature } from "../lib/genesis";
import { toBaseUnits } from "../lib/genesis-config";

const need = (n: string) => process.env[n] || (() => { throw new Error(`${n} is not set`); })();

async function main() {
  const connection = new Connection(need("SOLANA_RPC_URL"), "confirmed");
  if ((await connection.getGenesisHash()) !== GENESIS_HASHES.devnet) throw new Error("devnet only. Refusing to run.");
  const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("CREATOR_KEYPAIR"), "utf8"))));
  const mint = Keypair.generate();
  const sdk = new OnlinePumpSdk(connection);
  const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
  const quoteAmount = new BN(toBaseUnits(process.env.DEV_BUY_SOL ?? "0.2", 9).toString());
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: quoteAmount, quoteMint: PublicKey.default });
  const ixs = await PUMP_SDK.createV2AndBuyV2Instructions({ global, mint: mint.publicKey, name: "Proxima Stand-in Hive", symbol: "PHIVE", uri: "https://hive-launchpad.vercel.app/devnet-test.json", creator: creator.publicKey, user: creator.publicKey, amount, quoteAmount, mayhemMode: false, slippage: 5 });
  const createIdx = ixs.findIndex((i) => i.programId.equals(PUMP_PROGRAM_ID));
  const send = async (list: TransactionInstruction[], extra: Keypair[] = []) => {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...list] }).compileToV0Message());
    tx.sign([creator, ...extra]);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 5 });
    if ((await waitForSignature(connection, { signature, lastValidBlockHeight })) !== "landed") throw new Error(`failed ${signature}`);
    console.log(`  https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  };
  const createIx = createIdx >= 0 ? createIdx : 0;
  console.log(`creator ${creator.publicKey.toBase58()}\nstand-in $HIVE ${mint.publicKey.toBase58()}`);
  await send([ixs[createIx]], [mint]); // create and buy do not fit in one transaction
  await send(ixs.filter((_, n) => n !== createIx));
  console.log(`done: HIVE_MINT=${mint.publicKey.toBase58()}`);
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
