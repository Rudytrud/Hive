/**
 * Devnet end-to-end run of the Hive flywheel, through the keeper's real chain client.
 * Run by scripts/devnet/deploy.sh after the vault program is deployed. Refuses any cluster but devnet.
 *
 *   1. Checks Pump on devnet allows coins quoted in a pump coin (Global.maxCurveDepth > 0).
 *   2. Launches a SOL-quoted test coin (stands in for $HIVE) and a child coin quoted in it.
 *   3. Initializes the vault with the test coin (signed by the program's upgrade authority), funds
 *      it, and runs one full cycle on the bonding curves:
 *      commit -> buy test coin (main + child leg) -> buy child with it -> burn both -> finalize.
 *   4. PUMPSWAP=1: graduates both coins (wallet buys), migrates them to their canonical PumpSwap
 *      pools (Pump's permissionless migrate) and runs a second full cycle through PumpSwap.
 *      Needs several SOL of buys, so it is meant for a local fork; set it on public devnet only
 *      when the wallet can afford it.
 *
 * Progress is saved to scripts/devnet/.state.json so a rerun picks up where it stopped.
 * Env: HIVE_DEVNET_RPC, HIVE_PROGRAM_ID, HIVE_WALLET (path to the devnet keypair).
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK, canonicalPumpPoolPda } from "@pump-fun/pump-sdk/swap";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AddressLookupTableProgram, ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { SolanaChainClient } from "../src/chain";
import { confirmByPolling } from "../src/confirm";

const SAMPLE_SPACING = 20;
const MIN_SAMPLES = 3;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SOL = 1_000_000_000n;
const here = dirname(fileURLToPath(import.meta.url));
const statePath = join(here, "../../../scripts/devnet/.state.json");

type State = { programId?: string; hiveMint?: string; childMint?: string; seedCoins?: string[]; initialized?: boolean; cycles?: number[]; swapCycles?: number[]; lookupTable?: string };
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
  const res = await confirmByPolling(conn, sig, lastValidBlockHeight, t.serialize());
  if (res.err) throw new Error(`transaction failed: ${JSON.stringify(res.err)} ${tx(sig)}`);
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
    state.childMint = (await createChild(conn, wallet, sdk, hiveMint, "Hive Devnet Child", "HIVEC")).toBase58();
    save(state);
  } else console.log(`exists ${addr(state.childMint)}`);
  const childMint = new PublicKey(state.childMint);

  step("2c. Address lookup table for the keeper (buy transactions forward 17-27 venue accounts)");
  if (!state.lookupTable) {
    const vault = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], program)[0];
    const config = PublicKey.findProgramAddressSync([Buffer.from("config")], program)[0];
    const { getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } = await import("@solana/spl-token");
    const { GLOBAL_PDA, PUMP_FEE_CONFIG_PDA, PUMP_FEE_PROGRAM_ID, PUMP_EVENT_AUTHORITY_PDA, PUMP_AMM_EVENT_AUTHORITY_PDA, GLOBAL_VOLUME_ACCUMULATOR_PDA } = await import("@pump-fun/pump-sdk");
    const { GLOBAL_CONFIG_PDA, PUMP_AMM_FEE_CONFIG_PDA } = await import("@pump-fun/pump-sdk/swap");
    const keys = [program, config, vault, getAssociatedTokenAddressSync(NATIVE_MINT, vault, true, TOKEN_PROGRAM_ID), NATIVE_MINT, hiveMint,
      SystemProgram.programId, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID,
      GLOBAL_PDA, PUMP_FEE_CONFIG_PDA, PUMP_FEE_PROGRAM_ID, PUMP_EVENT_AUTHORITY_PDA, PUMP_AMM_EVENT_AUTHORITY_PDA, GLOBAL_VOLUME_ACCUMULATOR_PDA,
      GLOBAL_CONFIG_PDA, PUMP_AMM_FEE_CONFIG_PDA];
    const [create, table] = AddressLookupTableProgram.createLookupTable({ authority: wallet.publicKey, payer: wallet.publicKey, recentSlot: (await conn.getSlot("finalized")) - 1 });
    const extend = AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: wallet.publicKey, payer: wallet.publicKey, addresses: keys });
    const sig = await send(conn, wallet, [create, extend]);
    state.lookupTable = table.toBase58();
    save(state);
    console.log(`created ${addr(table)} with ${keys.length} static accounts\n  ${tx(sig)}`);
    await new Promise((r) => setTimeout(r, 2000)); // a table is usable one slot after its last extend
  } else console.log(`exists ${addr(state.lookupTable)}`);

  const chain = new SolanaChainClient(env("HIVE_DEVNET_RPC"), program, hiveMint, wallet, 5, new PublicKey(state.lookupTable));
  step("3. Initialize the vault");
  if (!(await conn.getAccountInfo(chain.config))) {
    // Program IDs and buy discriminators are pinned in the program; only the policy is passed.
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
      Buffer.from([1]), // PumpSwap route enabled
      Buffer.from(new Uint16Array([1000]).buffer), // max 10% under the live-reserve quote (fees included)
      Buffer.from(new Uint16Array([2000]).buffer), // max 20% price rise since commit (and vs the sample median)
      ...Array.from({ length: 8 }, () => Buffer.alloc(32)),
      i64(BigInt(SAMPLE_SPACING)), // keeper price samples at least 20 s apart
      Buffer.from([MIN_SAMPLES]), // commit needs 3 samples...
      i64(600n), // ...taken within the last 10 min
      u64(SOL / 10n), // $HIVE market must hold >= 0.1 SOL of (virtual) quote reserve (devnet curves start near 0.3 SOL)
      u64(1_000_000n), // a target market must hold >= 1 $HIVE (6 decimals) of quote reserve
      Buffer.from(new Uint16Array([2500]).buffer), // one buy may spend at most 25% of the quote reserve
    ]);
    const data = Buffer.concat([ix8("initialize"), params]);
    const programData = PublicKey.findProgramAddressSync([program.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    const keys = [
      { pubkey: wallet.publicKey, isSigner: true, isWritable: true },
      { pubkey: chain.config, isSigner: false, isWritable: true },
      { pubkey: chain.vaultPda, isSigner: false, isWritable: false },
      { pubkey: hiveMint, isSigner: false, isWritable: false },
      { pubkey: program, isSigner: false, isWritable: false },
      { pubkey: programData, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ];
    const sig = await send(conn, wallet, [{ programId: program, keys, data }]);
    console.log(`initialized (admin = upgrade authority)\n  ${tx(sig)}`);
  } else console.log("already initialized");
  state.initialized = true;
  save(state);

  step("4. Fund the vault");
  await fund(conn, wallet, chain);

  if ((await curveStatus(conn, hiveMint)) === "trading") {
    step("5. One full cycle on the bonding curves");
    const first = await runCycle(chain, childMint);
    state.cycles = [...new Set([...(state.cycles ?? []), first])];
    save(state);
  }

  if (process.env.PUMPSWAP === "1") {
    step("6. Graduate and migrate $HIVE to PumpSwap");
    if ((await curveStatus(conn, hiveMint)) !== "migrated") {
      await graduate(conn, wallet, sdk, hiveMint, null);
      await migrate(conn, wallet, sdk, hiveMint, PublicKey.default);
    } else console.log("  $HIVE already trades on PumpSwap");
    // A $HIVE-quoted child graduates only after (virtual quote x virtual tokens / remaining tokens) - virtual
    // quote more $HIVE goes into its curve. On devnet that is more $HIVE than the wallet and the $HIVE pool hold
    // together, so the child stays on its curve and the cycle mixes venues: $HIVE through PumpSwap, the child on
    // its curve. The child-on-PumpSwap leg is covered by the LiteSVM tests.
    const need = await hiveToGraduate(conn, childMint);
    const have = await walletHive(conn, wallet, hiveMint);
    if ((await curveStatus(conn, childMint)) === "trading" && need > 0n && need < have) {
      await graduate(conn, wallet, sdk, childMint, hiveMint);
    }
    if ((await curveStatus(conn, childMint)) === "complete") await migrate(conn, wallet, sdk, childMint, hiveMint);
    if ((await curveStatus(conn, childMint)) === "trading") console.log(`  child ${addr(childMint)} needs ${need} more $HIVE base units to graduate; the wallet holds ${have}. It stays on its curve.`);

    step("7. Full cycle with $HIVE bought through PumpSwap");
    await fund(conn, wallet, chain);
    const id = await runCycle(chain, childMint);
    state.swapCycles = [...new Set([...(state.swapCycles ?? []), id])];
    save(state);
  }

  step("Done");
  console.log(`\nAdd these to Vercel for a devnet preview:\n  NEXT_PUBLIC_HIVE_PROGRAM_ID=${program.toBase58()}\n  NEXT_PUBLIC_HIVE_MINT=${hiveMint.toBase58()}\n  NEXT_PUBLIC_TREASURY_PDA=${chain.vaultPda.toBase58()}`);
}

async function fund(conn: Connection, wallet: Keypair, chain: SolanaChainClient) {
  const want = 15n * (SOL / 100n); // 0.15 SOL
  const have = BigInt(await conn.getBalance(chain.vaultPda));
  if (have < want) {
    const sig = await send(conn, wallet, [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: chain.vaultPda, lamports: want - have })]);
    console.log(`sent ${Number(want - have) / 1e9} SOL to the vault ${addr(chain.vaultPda)}\n  ${tx(sig)}`);
  } else console.log(`vault holds ${Number(have) / 1e9} SOL`);
}

async function runCycle(chain: SolanaChainClient, childMint: PublicKey): Promise<number> {
  const log = async (s: string) => console.log(`  signed ${tx(s)}`);
  let v = await chain.vault();
  let id = v.openCycleId;
  if (id === null) {
    const wait = v.lastCycleTs + 61 - chain.now();
    if (wait > 0) {
      console.log(`waiting ${wait}s for the minimum cycle interval`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    // commit_targets checks the live price against the median of keeper-recorded samples (record_price).
    for (let n = 0; n < 20; n++) {
      const missing = await chain.missingSamples([chain.hiveMintKey.toBase58(), childMint.toBase58()]);
      if (missing.length === 0) break;
      const recorded = await chain.recordPrices(missing);
      console.log(`record_price ${recorded.map((m) => m.slice(0, 6)).join(", ") || "(spacing not elapsed)"}; still short: ${missing.length}`);
      await new Promise((r) => setTimeout(r, (SAMPLE_SPACING + 1) * 1000));
    }
    console.log("commit_targets");
    // The previous cycle's own buys moved the price; samples taken before them stay in the median until they
    // age out of sample_window (PriceMoved). Keep sampling and retry, as the keeper does on later passes.
    for (let attempt = 1; ; attempt++) {
      try {
        await chain.commitTargets(randomBytes(32).toString("hex"), [childMint.toBase58()], log);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/"Custom":60(15|28)\}/.test(msg) || attempt > 40) throw err;
        console.log(`  commit rejected (${/6015/.test(msg) ? "PriceMoved" : "InsufficientSamples"}); sampling and retrying in ${SAMPLE_SPACING + 10}s (attempt ${attempt})`);
        await chain.recordPrices([chain.hiveMintKey.toBase58(), childMint.toBase58()]);
        await new Promise((r) => setTimeout(r, (SAMPLE_SPACING + 10) * 1000));
      }
    }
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

  console.log(`cycle ${id} finalized: ${cy.finalized}`);
  console.log(`  SOL spent: ${Number(cy.solSpentMain + cy.solSpentTarget.reduce((a: bigint, b: bigint) => a + b, 0n)) / 1e9}`);
  console.log(`  child bought ${cy.childBought[0]}, burned ${cy.childBurned[0]}`);
  return id;
}

async function createChild(conn: Connection, wallet: Keypair, sdk: OnlinePumpSdk, hiveMint: PublicKey, name: string, symbol: string): Promise<PublicKey> {
  const global = await sdk.fetchGlobal();
  const mint = Keypair.generate();
  const pumpQuote = await sdk.fetchPumpQuote(hiveMint, { global });
  if (!pumpQuote) throw new Error("Pump says the test coin cannot be used as a quote.");
  const quoteTokenProgram = await sdk.fetchQuoteTokenProgram(hiveMint);
  const ix = await PUMP_SDK.createV2Instruction({
    mint: mint.publicKey, name, symbol, uri: "https://hive-launchpad.vercel.app/devnet-child.json",
    creator: wallet.publicKey, user: wallet.publicKey, mayhemMode: false, quoteMint: hiveMint, quoteTokenProgram, pumpQuote: pumpQuote.accounts,
  });
  const sig = await send(conn, wallet, [ix], [mint]);
  console.log(`created ${addr(mint.publicKey)}\n  ${tx(sig)}`);
  return mint.publicKey;
}

/** "trading" on the curve, "complete" (waiting for migration) or "migrated" to PumpSwap. */
async function curveStatus(conn: Connection, mint: PublicKey): Promise<"trading" | "complete" | "migrated"> {
  const d = (await conn.getAccountInfo(curveOf(mint)))!.data;
  if (d[48] !== 1) return "trading";
  return d.readBigUInt64LE(24) === 0n && d.readBigUInt64LE(32) === 0n ? "migrated" : "complete";
}

/** Quote units still needed to complete a curve: vQ * vT / (vT - realT) - vQ. */
async function hiveToGraduate(conn: Connection, mint: PublicKey): Promise<bigint> {
  const d = (await conn.getAccountInfo(curveOf(mint)))!.data;
  if (d[48] === 1) return 0n;
  const [vT, vQ, rT] = [d.readBigUInt64LE(8), d.readBigUInt64LE(16), d.readBigUInt64LE(24)];
  return (vQ * vT) / (vT - rT) - vQ;
}

async function walletHive(conn: Connection, wallet: Keypair, hiveMint: PublicKey): Promise<bigint> {
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const prog = (await conn.getAccountInfo(hiveMint))!.owner;
  const bal = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(hiveMint, wallet.publicKey, true, prog)).catch(() => null);
  return BigInt(bal?.value.amount ?? "0");
}

const curveOf = (mint: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), mint.toBuffer()], PUMP_PROGRAM_ID)[0];

/** Wallet buys until the curve completes. quote = null: SOL; otherwise the coin is paid in `quote`. */
async function graduate(conn: Connection, wallet: Keypair, sdk: OnlinePumpSdk, mint: PublicKey, quote: PublicKey | null) {
  for (let n = 0; n < 60; n++) {
    const info = await conn.getAccountInfo(curveOf(mint));
    if (info!.data[48] === 1) {
      console.log(`${mint.toBase58()} curve complete`);
      return;
    }
    const tokenProgram = info ? (await conn.getAccountInfo(mint))!.owner : undefined;
    const state = await sdk.fetchBuyState(mint, wallet.publicKey, tokenProgram);
    const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
    let spend: BN;
    if (quote) {
      const qProg = (await conn.getAccountInfo(quote))!.owner;
      const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
      const bal = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(quote, wallet.publicKey, true, qProg)).catch(() => null);
      const have = new BN(bal?.value.amount ?? "0");
      if (have.lt(new BN(1_000_000))) {
        await walletSwapBuy(conn, wallet, quote, SOL / 2n);
        continue;
      }
      spend = have.muln(95).divn(100);
    } else spend = new BN((SOL / 2n).toString());
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: state.bondingCurve.tokenTotalSupply, bondingCurve: state.bondingCurve, amount: spend, quoteMint: state.quoteMint });
    const ixs = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: state.bondingCurveAccountInfo, bondingCurve: state.bondingCurve, associatedUserAccountInfo: state.associatedUserAccountInfo, mint, user: wallet.publicKey, amount, quoteAmount: spend, slippage: 10, tokenProgram: tokenProgram!, quoteTokenProgram: state.quoteTokenProgram });
    const sig = await send(conn, wallet, ixs);
    console.log(`  wallet buy ${mint.toBase58().slice(0, 6)} for ${spend.toString()} ${quote ? "quote units" : "lamports"} ${tx(sig)}`);
  }
  throw new Error(`${mint.toBase58()} did not graduate`);
}

/** Wallet buys `mint` on its canonical SOL PumpSwap pool. */
async function walletSwapBuy(conn: Connection, wallet: Keypair, mint: PublicKey, lamports: bigint) {
  const amm = new OnlinePumpAmmSdk(conn);
  const state = await amm.swapSolanaState(canonicalPumpPoolPda(mint), wallet.publicKey);
  const ixs = await PUMP_AMM_SDK.buyQuoteInput(state, new BN(lamports.toString()), 10);
  const sig = await send(conn, wallet, ixs, [], 600_000);
  console.log(`  wallet PumpSwap buy ${mint.toBase58().slice(0, 6)} for ${Number(lamports) / 1e9} SOL ${tx(sig)}`);
}

/** Pump's migrate is permissionless once the curve is complete: anyone may pay to create the canonical pool. */
async function migrate(conn: Connection, wallet: Keypair, sdk: OnlinePumpSdk, mint: PublicKey, quote: PublicKey) {
  const quoteMint = quote.equals(PublicKey.default) ? new PublicKey("So11111111111111111111111111111111111111112") : quote;
  if (await conn.getAccountInfo(canonicalPumpPoolPda(mint, quoteMint))) {
    console.log(`${mint.toBase58()} already migrated`);
    return;
  }
  const global = await sdk.fetchGlobal();
  const baseTokenProgram = (await conn.getAccountInfo(mint))!.owner;
  // SOL curves store the zero key as quote; their pool is quoted in legacy wSOL (SPL Token).
  const quoteTokenProgram = quote.equals(PublicKey.default) ? TOKEN_PROGRAM_ID : (await conn.getAccountInfo(quote))!.owner;
  const ix = await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint, user: wallet.publicKey, quoteMint: quote, baseTokenProgram, quoteTokenProgram });
  const sig = await send(conn, wallet, [ix], [], 1_000_000);
  console.log(`migrated ${mint.toBase58()} -> pool ${canonicalPumpPoolPda(mint, quoteMint).toBase58()}\n  ${tx(sig)}`);
}

main().catch((e) => {
  console.error(`\nSTOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
