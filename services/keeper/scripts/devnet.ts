/**
 * Devnet end-to-end run of the Hive flywheel, through the keeper's real chain client.
 * Run by scripts/devnet/deploy.sh after the vault program is deployed. Refuses any cluster but devnet.
 *
 *   1. Checks Pump on devnet allows coins quoted in a pump coin (Global.maxCurveDepth > 0).
 *   2. Launches a SOL-quoted test coin (stands in for $HIVE) and a child coin quoted in it.
 *   3. Initializes the vault with the test coin, funds it, and runs one full cycle:
 *      commit -> buy test coin (main + child leg) -> buy child with it -> burn both -> finalize.
 *
 * Progress is saved to scripts/devnet/.state.json so a rerun picks up where it stopped.
 * Env: HIVE_DEVNET_RPC, HIVE_PROGRAM_ID, HIVE_WALLET (path to the devnet keypair).
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { SolanaChainClient } from "../src/chain";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SOL = 1_000_000_000n;
const here = dirname(fileURLToPath(import.meta.url));
const statePath = join(here, "../../../scripts/devnet/.state.json");

type State = { programId?: string; hiveMint?: string; childMint?: string; initialized?: boolean; cycles?: number[] };
const load = (): State => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {});
const save = (s: State) => writeFileSync(statePath, JSON.stringify(s, null, 2));
const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const addr = (a: PublicKey | string) => `https://explorer.solana.com/address/${a.toString()}?cluster=devnet`;
const step = (n: string) => console.log(`\n== ${n}`);
const ix8 = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const i64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(v);
  return b;
};

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function send(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], units = 500_000): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const t = new VersionedTransaction(
    new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs] }).compileToV0Message(),
  );
  t.sign([payer, ...signers]);
  const sim = await conn.simulateTransaction(t, { commitment: "confirmed" });
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}\n  ${(sim.value.logs ?? []).slice(-8).join("\n  ")}`);
  const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true, maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction failed: ${JSON.stringify(res.value.err)} ${tx(sig)}`);
  return sig;
}

async function main() {
  const conn = new Connection(env("HIVE_DEVNET_RPC"), "confirmed");
  if ((await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("This RPC is not Solana devnet. Refusing to run.");
  const program = new PublicKey(env("HIVE_PROGRAM_ID"));
  const wallet = SolanaChainClient.loadKeypair(env("HIVE_WALLET"));
  const sdk = new OnlinePumpSdk(conn);
  let state = load();
  if (state.programId !== program.toBase58()) state = { programId: program.toBase58() };
  save(state);
  console.log(`wallet ${wallet.publicKey.toBase58()}  balance ${(await conn.getBalance(wallet.publicKey)) / 1e9} SOL`);
  console.log(`program ${addr(program)}`);

  step("1. Pump on devnet");
  const global = await sdk.fetchGlobal();
  console.log(`Global.maxCurveDepth = ${global.maxCurveDepth}`);
  if (global.maxCurveDepth < 1) {
    throw new Error("Pump on devnet does not allow coins quoted in a pump coin (maxCurveDepth is 0). Paired launches cannot be tested on devnet.");
  }

  step("2a. Test coin standing in for $HIVE (quoted in SOL)");
  if (!state.hiveMint) {
    const mint = Keypair.generate();
    const feeConfig = await sdk.fetchFeeConfig();
    const quoteAmount = new BN((SOL / 20n).toString()); // 0.05 SOL first buy
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: quoteAmount, quoteMint: PublicKey.default });
    const ixs = await PUMP_SDK.createV2AndBuyV2Instructions({
      global, mint: mint.publicKey, name: "Hive Devnet Test", symbol: "HIVET", uri: "https://hive-launchpad.vercel.app/devnet-test.json",
      creator: wallet.publicKey, user: wallet.publicKey, amount, quoteAmount, mayhemMode: false, slippage: 5,
    });
    // create + ATA + buy reference ~33 accounts, over the 1232-byte transaction limit: send create first, then the buy.
    const createIx = ixs.findIndex((i) => i.programId.equals(PUMP_PROGRAM_ID));
    const sigCreate = await send(conn, wallet, [ixs[createIx]], [mint]);
    console.log(`  create ${tx(sigCreate)}`);
    const sig = await send(conn, wallet, ixs.filter((_, n) => n !== createIx));
    state.hiveMint = mint.publicKey.toBase58();
    save(state);
    console.log(`created ${addr(mint.publicKey)}\n  ${tx(sig)}`);
  } else console.log(`exists ${addr(state.hiveMint)}`);
  const hiveMint = new PublicKey(state.hiveMint);

  step("2b. Child coin quoted in the test coin (the paired launch Hive offers)");
  if (!state.childMint) {
    const mint = Keypair.generate();
    const pumpQuote = await sdk.fetchPumpQuote(hiveMint, { global });
    if (!pumpQuote) throw new Error("Pump says the test coin cannot be used as a quote.");
    const quoteTokenProgram = await sdk.fetchQuoteTokenProgram(hiveMint);
    const ix = await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey, name: "Hive Devnet Child", symbol: "HIVEC", uri: "https://hive-launchpad.vercel.app/devnet-child.json",
      creator: wallet.publicKey, user: wallet.publicKey, mayhemMode: false, quoteMint: hiveMint, quoteTokenProgram, pumpQuote: pumpQuote.accounts,
    });
    const sig = await send(conn, wallet, [ix], [mint]);
    state.childMint = mint.publicKey.toBase58();
    save(state);
    console.log(`created ${addr(mint.publicKey)}\n  ${tx(sig)}`);
  } else console.log(`exists ${addr(state.childMint)}`);
  const childMint = new PublicKey(state.childMint);

  const chain = new SolanaChainClient(env("HIVE_DEVNET_RPC"), program, hiveMint, wallet, 5);
  step("3. Initialize the vault");
  if (!(await conn.getAccountInfo(chain.config))) {
    // The vault may call only Pump's buy instruction; read its discriminator from an SDK-built buy.
    const tokenProgram = (await conn.getAccountInfo(hiveMint))!.owner;
    const buyState = await sdk.fetchBuyState(hiveMint, chain.vaultPda, tokenProgram);
    const probe = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: buyState.bondingCurveAccountInfo, bondingCurve: buyState.bondingCurve, associatedUserAccountInfo: buyState.associatedUserAccountInfo, mint: hiveMint, user: chain.vaultPda, amount: new BN(1000), quoteAmount: new BN(1000), slippage: 5, tokenProgram, quoteTokenProgram: buyState.quoteTokenProgram });
    const buy = probe.filter((i) => i.programId.equals(PUMP_PROGRAM_ID)).at(-1)!;
    const allowed = [buy.data.subarray(0, 8), ...Array.from({ length: 7 }, () => Buffer.alloc(8))];
    const params = Buffer.concat([
      wallet.publicKey.toBuffer(), // keeper (the devnet wallet plays every role)
      wallet.publicKey.toBuffer(), // guardian
      Buffer.from(new Uint16Array([5000]).buffer), // 50% to the main token
      Buffer.from([3, 0]), // max 3 targets; empty slots stay in the vault
      u64(SOL / 5n), // max 0.2 SOL per cycle
      u64(SOL / 100n), // min 0.01 SOL to run
      i64(60n), // min 60 s between cycles
      i64(86_400n), // 24 h timelock
      i64(600n), // 10 min cycle timeout
      ...allowed,
      ...Array.from({ length: 8 }, () => Buffer.alloc(32)),
    ]);
    const data = Buffer.concat([ix8("initialize"), params, PUMP_PROGRAM_ID.toBuffer(), PUMP_AMM_PROGRAM_ID.toBuffer()]);
    const keys = [
      { pubkey: wallet.publicKey, isSigner: true, isWritable: true },
      { pubkey: chain.config, isSigner: false, isWritable: true },
      { pubkey: chain.vaultPda, isSigner: false, isWritable: false },
      { pubkey: hiveMint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ];
    const sig = await send(conn, wallet, [{ programId: program, keys, data }]);
    console.log(`initialized, buy discriminator ${buy.data.subarray(0, 8).toString("hex")}\n  ${tx(sig)}`);
  } else console.log("already initialized");
  state.initialized = true;
  save(state);

  step("4. Fund the vault");
  const want = 15n * (SOL / 100n); // 0.15 SOL
  const have = BigInt(await conn.getBalance(chain.vaultPda));
  if (have < want) {
    const sig = await send(conn, wallet, [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: chain.vaultPda, lamports: want - have })]);
    console.log(`sent ${Number(want - have) / 1e9} SOL to the vault ${addr(chain.vaultPda)}\n  ${tx(sig)}`);
  } else console.log(`vault holds ${Number(have) / 1e9} SOL`);

  step("5. One full cycle");
  const log = async (s: string) => console.log(`  signed ${tx(s)}`);
  let v = await chain.vault();
  let id = v.openCycleId;
  if (id === null) {
    const wait = v.lastCycleTs + 61 - chain.now();
    if (wait > 0) {
      console.log(`waiting ${wait}s for the minimum cycle interval`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    console.log("commit_targets");
    await chain.commitTargets(randomBytes(32).toString("hex"), [childMint.toBase58()], log);
    v = await chain.vault();
    id = v.openCycleId!;
  }
  let cy = (await chain.cycle(id))!;
  console.log(`cycle ${id}: main ${Number(cy.mainSolBudget) / 1e9} SOL, child slot ${Number(cy.slotSolBudget) / 1e9} SOL`);
  if (cy.solSpentMain === 0n) {
    console.log("buy_hive (main leg)");
    await chain.buyHive(id, "main", cy.mainSolBudget, log);
  }
  cy = (await chain.cycle(id))!;
  if (cy.solSpentTarget[0] === 0n && cy.childBought[0] === 0n) {
    console.log("buy_hive (child leg)");
    await chain.buyHive(id, 0, cy.slotSolBudget, log);
  }
  cy = (await chain.cycle(id))!;
  if (cy.childBought[0] === 0n && cy.hiveForTarget[0] > 0n) {
    console.log("buy_target (child, paid in the test coin)");
    await chain.buyTarget(id, 0, cy.hiveForTarget[0], log);
  }
  cy = (await chain.cycle(id))!;
  if (cy.hiveForTarget[0] > 0n) {
    console.log("reassign leftover earmark to the burn");
    await chain.reassignToBurn(id, 0, log);
  }
  cy = (await chain.cycle(id))!;
  if (cy.hiveToBurn > 0n) {
    console.log("burn_hive");
    await chain.burnHive(id, log);
  }
  cy = (await chain.cycle(id))!;
  if (cy.childBought[0] > cy.childBurned[0]) {
    console.log("burn_target");
    await chain.burnTarget(id, 0, log);
  }
  console.log("finalize_cycle");
  await chain.finalize(id, log);
  cy = (await chain.cycle(id))!;
  state.cycles = [...new Set([...(state.cycles ?? []), id])];
  save(state);

  step("Done");
  console.log(`cycle ${id} finalized: ${cy.finalized}`);
  console.log(`  SOL spent: ${Number(cy.solSpentMain + cy.solSpentTarget.reduce((a: bigint, b: bigint) => a + b, 0n)) / 1e9}`);
  console.log(`  child bought ${cy.childBought[0]}, burned ${cy.childBurned[0]}`);
  console.log(`\nAdd these to Vercel for a devnet preview:\n  NEXT_PUBLIC_HIVE_PROGRAM_ID=${program.toBase58()}\n  NEXT_PUBLIC_HIVE_MINT=${hiveMint.toBase58()}\n  NEXT_PUBLIC_TREASURY_PDA=${chain.vaultPda.toBase58()}`);
}

main().catch((e) => {
  console.error(`\nSTOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
