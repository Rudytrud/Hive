import { feeSharingConfigPda, getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { hiveNeededForDevBuys, resolveUri, toBaseUnits, type GenesisConfig } from "./genesis-config";
import { pairedFeeShareInstructions, planLaunch } from "./launch";

/**
 * Genesis: launch $HIVE (SOL-quoted) and, straight after, every coin in config/genesis-paired-tokens.json
 * quoted in $HIVE. Shared by the devnet script (keypair signer) and the /launch/genesis admin page (browser wallet).
 *
 * Order, one transaction each (see docs/MAINNET-LAUNCH-RUNBOOK.md 4b for why not a bundle):
 *   $HIVE create -> $HIVE dev buy (SOL) -> $HIVE fee sharing, 100% to the vault
 *   then per paired coin: create -> dev buy paid in $HIVE (bought by the $HIVE dev buy) -> fee sharing (creator/vault) -> register
 *
 * Idempotent: every mint keypair is saved before its create is sent, and every step first checks the chain
 * (mint exists, sharing config already has the wanted shareholders, a saved signature landed), so a rerun after
 * any failure finishes the job without creating a second coin or a second dev buy.
 */
export interface GenesisSigner {
  publicKey: PublicKey;
  /** Signs in place of the wallet; transactions may already carry the mint keypair's signature. */
  signAll(txs: VersionedTransaction[]): Promise<VersionedTransaction[]>;
}

export interface SentStep {
  signature: string;
  lastValidBlockHeight: number;
}

export interface GenesisCoinState {
  role: "hive" | "paired";
  name: string;
  symbol: string;
  mint: string;
  /** The mint keypair, kept so a retry reuses the address. Useless once the create landed (Pump owns the mint). */
  mintSecret: number[];
  uri: string;
  create?: SentStep;
  devBuy?: SentStep;
  feeShare?: SentStep;
  registered?: boolean;
}

export interface GenesisState {
  version: 1;
  genesisHash: string;
  creator: string;
  hiveMint?: string;
  coins: Record<string, GenesisCoinState>;
}

export interface GenesisStore {
  load(): GenesisState | null;
  save(state: GenesisState): void;
}

export interface GenesisReportRow {
  role: "hive" | "paired";
  name: string;
  symbol: string;
  mint: string;
  status: "created" | "existed";
  signatures: { create?: string; devBuy?: string; feeShare?: string };
  registered: boolean | "skipped";
}

export interface GenesisOptions {
  connection: Connection;
  signer: GenesisSigner;
  config: GenesisConfig;
  store: GenesisStore;
  /** The Hive vault PDA (["sol_vault"] of the program). $HIVE fees go 100% here; paired coins send their treasury share. */
  vault: PublicKey;
  /** Set when $HIVE already exists: only the paired coins are launched. */
  existingHiveMint?: PublicKey;
  appUrl?: string;
  slippagePct?: number;
  /** Registers a paired coin with the site index (POST /api/launch/confirm). Return false when the site refused (e.g. prelaunch). */
  register?: (coin: { mint: string; signature: string; name: string; symbol: string; uri: string }) => Promise<boolean>;
  log?: (line: string) => void;
}

export class GenesisError extends Error {}

const keyOf = (role: "hive" | "paired", symbol: string) => `${role}:${symbol.toUpperCase()}`;

/** HTTP polling (no websocket needed). Resolves "landed" / "failed" / "expired". */
export async function waitForSignature(connection: Connection, step: SentStep, pollMs = 1500): Promise<"landed" | "failed" | "expired"> {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([step.signature], { searchTransactionHistory: true });
    const st = value[0];
    if (st?.err) return "failed";
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return "landed";
    if ((await connection.getBlockHeight("confirmed")) > step.lastValidBlockHeight) {
      // One last look: it may have landed in the final slots.
      const again = (await connection.getSignatureStatuses([step.signature], { searchTransactionHistory: true })).value[0];
      if (again && !again.err && again.confirmationStatus) return "landed";
      return again?.err ? "failed" : "expired";
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** A previously sent step: "landed" means skip it, anything else means build and send it again. */
async function priorOutcome(connection: Connection, step: SentStep | undefined) {
  return step ? waitForSignature(connection, step) : "none";
}

export async function runGenesis(o: GenesisOptions): Promise<GenesisReportRow[]> {
  const { connection, signer, config, store, vault } = o;
  const log = o.log ?? (() => {});
  const slippage = o.slippagePct ?? 3;
  const creator = signer.publicKey;
  const genesisHash = await connection.getGenesisHash();
  const sdk = new OnlinePumpSdk(connection);

  let state = store.load();
  if (state && (state.genesisHash !== genesisHash || state.creator !== creator.toBase58())) {
    throw new GenesisError(`The saved genesis state belongs to another cluster or wallet (${state.creator}). Use a fresh state file.`);
  }
  state ??= { version: 1, genesisHash, creator: creator.toBase58(), coins: {} };
  if (o.existingHiveMint) {
    if (state.hiveMint && state.hiveMint !== o.existingHiveMint.toBase58()) throw new GenesisError(`Saved state is for $HIVE ${state.hiveMint}, not ${o.existingHiveMint.toBase58()}.`);
    state.hiveMint = o.existingHiveMint.toBase58();
  }
  const save = () => store.save(state!);
  save();
  const rows: GenesisReportRow[] = [];

  const coinFor = (role: "hive" | "paired", name: string, symbol: string, rawUri: string): GenesisCoinState => {
    const k = keyOf(role, symbol);
    if (!state!.coins[k]) {
      const kp = Keypair.generate();
      // The uri is resolved (and saved) only when the coin is first planned, so a resume needs no site URL.
      const uri = resolveUri(rawUri, o.appUrl);
      state!.coins[k] = { role, name, symbol, uri, mint: kp.publicKey.toBase58(), mintSecret: Array.from(kp.secretKey) };
      save(); // saved before anything is signed or sent
    }
    return state!.coins[k];
  };

  async function send(ixs: TransactionInstruction[], units: number, extraSigner?: Keypair): Promise<SentStep> {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    let tx = new VersionedTransaction(
      new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs] }).compileToV0Message(),
    );
    if (tx.serialize().length > 1232) throw new GenesisError("A genesis transaction is over 1232 bytes.");
    const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed", replaceRecentBlockhash: false });
    if (sim.value.err) throw new GenesisError(`Simulation failed, nothing sent: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).filter((l) => /Error|failed|insufficient/i.test(l)).slice(-3).join(" ")}`);
    if (extraSigner) tx.sign([extraSigner]);
    [tx] = await signer.signAll([tx]);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    return { signature, lastValidBlockHeight };
  }

  /** Records the step before waiting, so an interrupted run can still find out whether it landed. */
  async function sendStep(coin: GenesisCoinState, key: "create" | "devBuy" | "feeShare", build: () => Promise<SentStep>) {
    const step = await build();
    coin[key] = step;
    save();
    const outcome = await waitForSignature(connection, step);
    if (outcome !== "landed") throw new GenesisError(`${coin.symbol} ${key} ${outcome}: ${step.signature}. Rerun to retry; finished steps are skipped.`);
    log(`  ${coin.symbol} ${key} ${step.signature}`);
  }

  /** A buy on a live curve, quoted from its current reserves (others may have bought since the create). */
  async function devBuyInstructions(mint: PublicKey, quoteAmount: BN): Promise<TransactionInstruction[]> {
    const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
    const tokenProgram = (await connection.getAccountInfo(mint, "confirmed"))!.owner;
    const b = await sdk.fetchBuyState(mint, creator, tokenProgram);
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: b.bondingCurve.tokenTotalSupply, bondingCurve: b.bondingCurve, amount: quoteAmount, quoteMint: b.quoteMint });
    return PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: b.bondingCurveAccountInfo, bondingCurve: b.bondingCurve, associatedUserAccountInfo: b.associatedUserAccountInfo, mint, user: creator, amount, quoteAmount, slippage: 5, tokenProgram, quoteTokenProgram: b.quoteTokenProgram });
  }

  async function sharingConfigHas(mint: PublicKey, want: PublicKey[]): Promise<boolean> {
    const info = await connection.getAccountInfo(feeSharingConfigPda(mint), "confirmed");
    if (!info) return false;
    const cfg = PUMP_SDK.decodeSharingConfig(info);
    const have = cfg.shareholders.map((s) => s.address.toBase58()).sort();
    return have.length === want.length && want.map((w) => w.toBase58()).sort().every((w, i) => w === have[i]);
  }

  // ---- $HIVE --------------------------------------------------------------------------------------
  if (!state.hiveMint) {
    if (!config.hive) throw new GenesisError("No $HIVE mint given and the config has no `hive` entry to launch.");
    const h = config.hive;
    const coin = coinFor("hive", h.name, h.symbol, h.uri);
    const mintKp = Keypair.fromSecretKey(Uint8Array.from(coin.mintSecret));
    const mint = mintKp.publicKey;
    const existed = !!(await connection.getAccountInfo(mint, "confirmed"));
    log(`$HIVE ${coin.symbol} ${mint.toBase58()}${existed ? " (exists)" : ""}`);
    const devBuy = toBaseUnits(h.devBuySol, 9);
    const quoteAmount = new BN(devBuy.toString());
    // create + ATA + buy reference ~33 accounts, over the 1232-byte limit: create, then the buy (found in devnet.ts).
    const createIx = await PUMP_SDK.createV2Instruction({ mint, name: h.name, symbol: h.symbol, uri: coin.uri, creator, user: creator, mayhemMode: false });
    if (!existed && (await priorOutcome(connection, coin.create)) !== "landed") {
      await sendStep(coin, "create", () => send([createIx], 300_000, mintKp));
    }
    if (devBuy > 0n && (await priorOutcome(connection, coin.devBuy)) !== "landed") {
      // A buy against a curve created by someone else's buys since: re-quote from the live curve.
      const live = await devBuyInstructions(mint, quoteAmount);
      await sendStep(coin, "devBuy", () => send(live, 300_000));
    }
    if (!(await sharingConfigHas(mint, [vault])) && (await priorOutcome(connection, coin.feeShare)) !== "landed") {
      const fee: TransactionInstruction[] = [await PUMP_SDK.sweepCreatorFeeInstruction({ payer: creator, mint, creator, quoteMint: PublicKey.default })];
      if (!(await connection.getAccountInfo(feeSharingConfigPda(mint), "confirmed"))) fee.push(await PUMP_SDK.createFeeSharingConfig({ creator, mint, pool: null }));
      fee.push(await PUMP_SDK.updateFeeShares({ authority: creator, mint, currentShareholders: [creator], newShareholders: [{ address: vault, shareBps: 10_000 }] }));
      await sendStep(coin, "feeShare", () => send(fee, 300_000));
    }
    state.hiveMint = mint.toBase58();
    save();
    rows.push({ role: "hive", name: coin.name, symbol: coin.symbol, mint: coin.mint, status: existed ? "existed" : "created", signatures: { create: coin.create?.signature, devBuy: coin.devBuy?.signature, feeShare: coin.feeShare?.signature }, registered: "skipped" });
  } else {
    log(`$HIVE exists: ${state.hiveMint}`);
    const c = Object.values(state.coins).find((x) => x.role === "hive" && x.mint === state!.hiveMint);
    if (c) rows.push({ role: "hive", name: c.name, symbol: c.symbol, mint: c.mint, status: "existed", signatures: { create: c.create?.signature, devBuy: c.devBuy?.signature, feeShare: c.feeShare?.signature }, registered: "skipped" });
  }
  const hiveMint = new PublicKey(state.hiveMint);

  // ---- paired coins ------------------------------------------------------------------------------
  const quoteTokenProgram = await sdk.fetchQuoteTokenProgram(hiveMint);
  const pending = config.pairedTokens.filter((t) => !state!.coins[keyOf("paired", t.symbol)]?.create);
  const needHive = hiveNeededForDevBuys({ ...config, pairedTokens: pending }, slippage);
  if (needHive > 0n) {
    const bal = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(hiveMint, creator, false, quoteTokenProgram), "confirmed").catch(() => null);
    const have = BigInt(bal?.value.amount ?? "0");
    if (have < needHive) throw new GenesisError(`The paired dev buys need ${needHive} $HIVE base units (slippage included); the wallet holds ${have}. Raise hive.devBuySol or lower devBuyHive.`);
  }

  for (const t of config.pairedTokens) {
    const coin = coinFor("paired", t.name, t.symbol, t.uri);
    const mintKp = Keypair.fromSecretKey(Uint8Array.from(coin.mintSecret));
    const mint = mintKp.publicKey;
    const existed = !!(await connection.getAccountInfo(mint, "confirmed"));
    const createdNow = !existed && (await priorOutcome(connection, coin.create)) !== "landed";
    log(`paired ${coin.symbol} ${mint.toBase58()}${createdNow ? "" : " (exists)"}`);
    if (createdNow) {
      const plan = await planLaunch({ connection, creator, hiveMint, treasury: vault, treasuryShareBps: t.treasuryShareBps, name: t.name, symbol: t.symbol, uri: coin.uri, initialBuyHive: 0n, slippagePct: slippage, mint: mintKp });
      await sendStep(coin, "create", async () => {
        const [signed] = await signer.signAll([plan.createTx]);
        const signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: true, maxRetries: 5 });
        return { signature, lastValidBlockHeight: plan.lastValidBlockHeight };
      });
    }
    // Dev buy in its own transaction: create + buy of a $HIVE-quoted coin is over 1232 bytes without a lookup table.
    const devBuyHive = toBaseUnits(t.devBuyHive, 6);
    if (devBuyHive > 0n && (await priorOutcome(connection, coin.devBuy)) !== "landed") {
      await sendStep(coin, "devBuy", async () => send(await devBuyInstructions(mint, new BN(devBuyHive.toString())), 400_000));
    }
    const holders = t.treasuryShareBps >= 10_000 ? [vault] : t.treasuryShareBps <= 0 ? [creator] : [creator, vault];
    if (!(await sharingConfigHas(mint, holders)) && (await priorOutcome(connection, coin.feeShare)) !== "landed") {
      let ixs = await pairedFeeShareInstructions({ creator, mint, hiveMint, quoteTokenProgram, treasury: vault, treasuryShareBps: t.treasuryShareBps });
      if (await connection.getAccountInfo(feeSharingConfigPda(mint), "confirmed")) ixs = ixs.filter((_, i) => i !== 1); // config already created by an earlier attempt
      await sendStep(coin, "feeShare", () => send(ixs, 300_000));
    }
    if (!coin.registered && o.register && coin.create) {
      coin.registered = await o.register({ mint: coin.mint, signature: coin.create.signature, name: coin.name, symbol: coin.symbol, uri: coin.uri });
      save();
    }
    rows.push({ role: "paired", name: coin.name, symbol: coin.symbol, mint: coin.mint, status: createdNow ? "created" : "existed", signatures: { create: coin.create?.signature, devBuy: coin.devBuy?.signature, feeShare: coin.feeShare?.signature }, registered: o.register ? !!coin.registered : "skipped" });
  }
  return rows;
}

export function formatReport(rows: GenesisReportRow[], cluster: string): string {
  const q = cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`;
  const lines = rows.map((r) => {
    const tx = Object.entries(r.signatures).filter(([, s]) => s).map(([k, s]) => `    ${k}: https://explorer.solana.com/tx/${s}${q}`);
    return [`${r.role === "hive" ? "$HIVE " : "paired"} ${r.symbol.padEnd(6)} ${r.mint} (${r.status}; registered: ${r.registered})`, `    mint: https://explorer.solana.com/address/${r.mint}${q}`, `    pump: https://pump.fun/coin/${r.mint}`, ...tx].join("\n");
  });
  return lines.join("\n");
}
