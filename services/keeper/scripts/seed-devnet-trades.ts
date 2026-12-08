/**
 * Devnet-only helper for testing ranking: launches extra coins paired to the test $HIVE and has throwaway
 * wallets buy them with different breadth and size, so the keeper has real indexed trades to rank.
 * Uses scripts/devnet/.state.json from devnet.ts. Refuses any cluster but devnet (or a devnet fork).
 *   HIVE_DEVNET_RPC=... HIVE_WALLET=path pnpm --filter @hive/keeper exec tsx scripts/seed-devnet-trades.ts
 * Env SEED_PLAN (optional): JSON like [[6,0.004],[4,0.006]] = per coin [buyers, SOL each buyer spends on $HIVE].
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { SolanaChainClient } from "../src/chain";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const here = dirname(fileURLToPath(import.meta.url));
const statePath = join(here, "../../../scripts/devnet/.state.json");
const env = (n: string) => process.env[n] ?? (() => { throw new Error(`${n} is not set`); })();

async function send(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const t = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs] }).compileToV0Message());
  t.sign([payer, ...signers]);
  const sim = await conn.simulateTransaction(t, { commitment: "confirmed" });
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}\n  ${(sim.value.logs ?? []).slice(-6).join("\n  ")}`);
  const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true, maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction failed: ${JSON.stringify(res.value.err)} ${sig}`);
  return sig;
}

async function buy(conn: Connection, sdk: OnlinePumpSdk, user: Keypair, mint: PublicKey, quoteAmount: bigint): Promise<string> {
  const tokenProgram = (await conn.getAccountInfo(mint))!.owner;
  const s = await sdk.fetchBuyState(mint, user.publicKey, tokenProgram);
  const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
  const q = new BN(quoteAmount.toString());
  const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: s.bondingCurve.tokenTotalSupply, bondingCurve: s.bondingCurve, amount: q, quoteMint: s.quoteMint });
  const ixs = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: s.bondingCurveAccountInfo, bondingCurve: s.bondingCurve, associatedUserAccountInfo: s.associatedUserAccountInfo, mint, user: user.publicKey, amount, quoteAmount: q, slippage: 10, tokenProgram, quoteTokenProgram: s.quoteTokenProgram });
  return send(conn, user, ixs);
}

async function main() {
  const conn = new Connection(env("HIVE_DEVNET_RPC"), "confirmed");
  if ((await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("This RPC is not Solana devnet. Refusing to run.");
  const wallet = SolanaChainClient.loadKeypair(env("HIVE_WALLET"));
  const sdk = new OnlinePumpSdk(conn);
  const state = JSON.parse(readFileSync(statePath, "utf8")) as { hiveMint: string; childMint: string; seedCoins?: string[] };
  const hive = new PublicKey(state.hiveMint);
  const plan: Array<[number, number]> = JSON.parse(process.env.SEED_PLAN ?? "[[6,0.004],[4,0.006],[3,0.003],[2,0.01]]");
  const coins = [state.childMint, ...(state.seedCoins ?? [])];
  const global = await sdk.fetchGlobal();
  while (coins.length < plan.length) {
    const mint = Keypair.generate();
    const pumpQuote = await sdk.fetchPumpQuote(hive, { global });
    if (!pumpQuote) throw new Error("test $HIVE cannot be used as a quote");
    const ix = await PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: `Hive Seed ${coins.length}`, symbol: `HSD${coins.length}`, uri: "https://hive-launchpad.vercel.app/devnet-child.json", creator: wallet.publicKey, user: wallet.publicKey, mayhemMode: false, quoteMint: hive, quoteTokenProgram: await sdk.fetchQuoteTokenProgram(hive), pumpQuote: pumpQuote.accounts });
    await send(conn, wallet, [ix], [mint]);
    coins.push(mint.publicKey.toBase58());
    state.seedCoins = coins.slice(1);
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    console.log(`created paired coin ${mint.publicKey.toBase58()}`);
  }
  const hiveProgram = (await conn.getAccountInfo(hive))!.owner;
  for (const [c, [buyers, sol]] of plan.entries()) {
    const mint = new PublicKey(coins[c]);
    for (let b = 0; b < buyers; b++) {
      const u = Keypair.generate();
      await send(conn, wallet, [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: u.publicKey, lamports: Math.round((sol + 0.02) * 1e9) })]);
      await buy(conn, sdk, u, hive, BigInt(Math.round(sol * 1e9)));
      const held = BigInt((await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(hive, u.publicKey, false, hiveProgram))).value.amount);
      const sig = await buy(conn, sdk, u, mint, (held * 90n) / 100n);
      console.log(`coin ${c} ${mint.toBase58().slice(0, 6)} buyer ${b + 1}/${buyers} spent ${(held * 90n) / 100n} $HIVE units  ${sig.slice(0, 16)}…`);
    }
  }
}
main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
