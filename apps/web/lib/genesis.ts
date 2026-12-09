import { bondingCurvePda, feeSharingConfigPda, getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { hiveNeededForDevBuys, pairedShareholders, resolveUri, toBaseUnits, type GenesisConfig } from "./genesis-config";
import { checkHiveMint, hiveFeeStatus, HiveMintError, type HiveFeeStatus, type HiveMintInfo } from "./hive-mint";
import { pairedFeeShareInstructions, planLaunch } from "./launch";

/**
 * Genesis: launch the coins in config/genesis-paired-tokens.json (BEE, HONEY, ...) quoted in an EXISTING $HIVE.
 * $HIVE itself is not launched here: Pip creates it outside Hive (Proxima on Pump.fun, SOL-paired, his own wallet).
 * Shared by the devnet script (keypair signer) and the /launch/genesis admin page (browser wallet).
 *
 * Before anything is saved or signed (`genesisPreflight`): right cluster, right wallet, $HIVE is a live Pump coin that can
 * be a quote token, $HIVE's creator fees already go 100% to the vault, and the wallet holds enough $HIVE for the dev buys.
 * Then per paired coin, one transaction each (see docs/MAINNET-LAUNCH-RUNBOOK.md 4b for why not a bundle):
 *   create -> dev buy paid in $HIVE -> fee sharing (creator/vault) -> register
 * An optional, off-by-default step first buys $HIVE with SOL (`buyHiveSol`) so the wallet can afford the dev buys.
 *
 * Idempotent: every mint keypair is saved before its create is sent, and every step first checks the chain
 * (curve exists, sharing config already has the wanted shareholders, a saved signature landed), so a rerun after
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
  role: "paired";
  name: string;
  symbol: string;
  mint: string;
  /** The mint keypair, kept so a retry reuses the address. Deleted as soon as the create has landed. */
  mintSecret?: number[];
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
  /** The optional "buy $HIVE with SOL first" transaction (buyHiveSol). */
  fundHive?: SentStep;
  coins: Record<string, GenesisCoinState>;
}

export interface GenesisStore {
  load(): GenesisState | null;
  save(state: GenesisState): void;
}

export interface GenesisReportRow {
  role: "paired";
  name: string;
  symbol: string;
  mint: string;
  status: "created" | "existed";
  signatures: { create?: string; devBuy?: string; feeShare?: string };
  registered: boolean | "skipped";
}

export const GENESIS_HASHES = {
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
} as const;
/** $HIVE dev buys and the $HIVE budget check use the same slippage, in percent. */
export const DEV_BUY_SLIPPAGE_PCT = 5;

export interface GenesisOptions {
  connection: Connection;
  /** The cluster the operator means to use. The run stops before saving or signing anything if the RPC is another cluster. */
  expectedGenesisHash: string;
  signer: GenesisSigner;
  config: GenesisConfig;
  store: GenesisStore;
  /** The Hive vault PDA (["sol_vault"] of the program). $HIVE fees go 100% here; paired coins send their treasury share. */
  vault: PublicKey;
  /** The existing $HIVE mint (launched outside Hive). */
  hiveMint: PublicKey;
  /** Opt-in (default off): spend this many SOL to buy the $HIVE the dev buys need, before the first create. Curve-stage $HIVE only. */
  buyHiveSol?: string;
  appUrl?: string;
  slippagePct?: number; // create-time slippage for planLaunch
  /** Registers a paired coin with the site index (POST /api/launch/confirm). Return false when the site refused (e.g. prelaunch). */
  register?: (coin: { mint: string; signature: string; name: string; symbol: string; uri: string }) => Promise<boolean>;
  log?: (line: string) => void;
}

export class GenesisError extends Error {}

const keyOf = (role: "paired", symbol: string) => `${role}:${symbol.toUpperCase()}`;
export const networkOf = (genesisHash: string): "devnet" | "mainnet-beta" | null => (genesisHash === GENESIS_HASHES.devnet ? "devnet" : genesisHash === GENESIS_HASHES["mainnet-beta"] ? "mainnet-beta" : null);

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Base58 of raw bytes (a transaction signature), so a signed transaction's id is known before it is broadcast. */
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

/**
 * HTTP polling (no websocket needed). "landed" = confirmed or finalized without error; "failed" = confirmed or
 * finalized with an error; "expired" = never seen and the blockhash is past its last valid height, measured at
 * finalized commitment so a fork cannot fake it. Processed-level results are never trusted.
 */
export async function waitForSignature(connection: Connection, step: SentStep, pollMs = 1500): Promise<"landed" | "failed" | "expired"> {
  const look = async () => (await connection.getSignatureStatuses([step.signature], { searchTransactionHistory: true })).value[0];
  const verdict = (st: Awaited<ReturnType<typeof look>>) => (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") ? (st.err ? "failed" : "landed") : null);
  for (;;) {
    const v = verdict(await look());
    if (v) return v;
    if ((await connection.getBlockHeight("finalized")) > step.lastValidBlockHeight) {
      // One last look: it may have landed in the final slots.
      return verdict(await look()) ?? "expired";
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** A previously sent step: "landed" means skip it, anything else means build and send it again. */
async function priorOutcome(connection: Connection, step: SentStep | undefined) {
  return step ? waitForSignature(connection, step) : "none";
}

export interface GenesisPreflight {
  ok: boolean;
  problems: string[];
  network: "devnet" | "mainnet-beta" | null;
  hive?: HiveMintInfo;
  fee?: HiveFeeStatus;
  /** $HIVE base units the unrecorded paired dev buys need (slippage included) and the wallet holds right now. */
  needHive: bigint;
  haveHive: bigint;
  /** True when the only problem is a $HIVE shortfall that buyHiveSol will fix. */
  fundable: boolean;
}

/** Read-only. Everything that can be checked before the first signature, as a list of problems (never throws on a finding). */
export async function genesisPreflight(o: Pick<GenesisOptions, "connection" | "expectedGenesisHash" | "config" | "vault" | "hiveMint" | "buyHiveSol"> & { creator: PublicKey; state?: GenesisState | null }): Promise<GenesisPreflight> {
  const { connection, config, vault, hiveMint, creator } = o;
  const problems: string[] = [];
  const out: GenesisPreflight = { ok: false, problems, network: null, needHive: 0n, haveHive: 0n, fundable: false };
  const genesisHash = await connection.getGenesisHash();
  out.network = networkOf(genesisHash);
  if (genesisHash !== o.expectedGenesisHash) {
    problems.push(`The RPC is on a different cluster (genesis ${genesisHash}) than the one you chose (${o.expectedGenesisHash}).`);
    return out;
  }
  const net = out.network;
  if (net === "mainnet-beta") {
    const flagged = config.pairedTokens.filter((t) => t.placeholderMetadata).map((t) => t.symbol);
    if (flagged.length) problems.push(`Placeholder metadata (${flagged.join(", ")}) must be replaced before a mainnet launch.`);
  }
  const wantLauncher = net ? config.launchWallet[net] : undefined;
  if (wantLauncher && wantLauncher !== creator.toBase58()) problems.push(`This network's launch wallet is ${wantLauncher}; the connected wallet is ${creator.toBase58()}. Switch wallets.`);
  if (config.hive.mint && config.hive.mint !== hiveMint.toBase58()) problems.push(`The config names $HIVE ${config.hive.mint}, not ${hiveMint.toBase58()}.`);

  try {
    out.hive = await checkHiveMint(connection, hiveMint);
  } catch (e) {
    problems.push(e instanceof HiveMintError ? e.message : `Could not read $HIVE: ${e instanceof Error ? e.message : String(e)}`);
    return Object.assign(out, { ok: false });
  }
  const wantCreator = net ? config.hive.creator[net] : undefined;
  try {
    out.fee = await hiveFeeStatus(connection, hiveMint, vault, wantCreator ? new PublicKey(wantCreator) : undefined);
    if (out.fee.state !== "match") problems.push(`$HIVE's creator fees do not go 100% to the vault yet. ${out.fee.detail} Set that first (runbook 4b step 2).`);
    else if (out.fee.adminIsExpectedCreator === false) problems.push(`$HIVE's fee sharing is controlled by ${out.fee.admin}, not the expected creator wallet ${wantCreator}.`);
  } catch (e) {
    problems.push(`Could not read $HIVE's fee sharing: ${e instanceof Error ? e.message : String(e)}`);
  }

  // $HIVE the wallet needs for dev buys that are not recorded as done yet.
  const pending = config.pairedTokens.filter((t) => toBaseUnits(t.devBuyHive, 6) > 0n && !o.state?.coins[keyOf("paired", t.symbol)]?.devBuy);
  out.needHive = hiveNeededForDevBuys({ ...config, pairedTokens: pending }, DEV_BUY_SLIPPAGE_PCT);
  if (out.needHive > 0n) {
    const prog = new PublicKey(out.hive.tokenProgram);
    const bal = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(hiveMint, creator, false, prog), "confirmed").catch(() => null);
    out.haveHive = BigInt(bal?.value.amount ?? "0");
    if (out.haveHive < out.needHive) {
      if (o.buyHiveSol && toBaseUnits(o.buyHiveSol, 9) > 0n && out.hive.stage === "curve" && !o.state?.fundHive) out.fundable = true;
      else problems.push(`The paired dev buys need ${out.needHive} $HIVE base units (slippage included) and ${creator.toBase58()} holds ${out.haveHive}. Buy $HIVE with this wallet (or lower devBuyHive${out.hive.stage === "curve" ? ", or opt in to buying it with SOL" : ""}) and rerun.`);
    }
  }
  out.ok = problems.length === 0;
  return out;
}

export async function runGenesis(o: GenesisOptions): Promise<GenesisReportRow[]> {
  const { connection, signer, config, store, vault, hiveMint } = o;
  const log = o.log ?? (() => {});
  const slippage = o.slippagePct ?? 3;
  const creator = signer.publicKey;
  const genesisHash = await connection.getGenesisHash();
  const sdk = new OnlinePumpSdk(connection);

  let state = store.load();
  if (state && (state.genesisHash !== genesisHash || state.creator !== creator.toBase58())) {
    throw new GenesisError(`The saved genesis state belongs to another cluster or wallet (${state.creator}). Use a fresh state file.`);
  }
  if (state?.hiveMint && state.hiveMint !== hiveMint.toBase58()) throw new GenesisError(`Saved state is for $HIVE ${state.hiveMint}, not ${hiveMint.toBase58()}.`);
  // Nothing is saved or signed until every precondition holds.
  const pre = await genesisPreflight({ ...o, creator, state });
  if (!pre.ok && !pre.fundable) throw new GenesisError(`Preflight failed, nothing was signed:\n - ${pre.problems.join("\n - ")}`);
  log(`$HIVE ${hiveMint.toBase58()} (${pre.hive!.stage}); fee sharing -> vault (${pre.fee!.admin ?? "?"} controls it)`);
  state ??= { version: 1, genesisHash, creator: creator.toBase58(), coins: {} };
  state.hiveMint = hiveMint.toBase58();
  const save = () => store.save(state!);
  save();
  const rows: GenesisReportRow[] = [];

  const coinFor = (role: "paired", name: string, symbol: string, rawUri: string): GenesisCoinState => {
    const k = keyOf(role, symbol);
    const prior = state!.coins[k];
    if (prior) {
      // A resume must execute the plan that was planned, not a config edited since.
      const drift = prior.name !== name || (!rawUri.startsWith("/") || o.appUrl ? prior.uri !== resolveUri(rawUri, o.appUrl) : false);
      if (drift) throw new GenesisError(`${symbol}: the config changed since this coin was planned (name or metadata uri). Restore the old values or start with a fresh state file.`);
    } else {
      const kp = Keypair.generate();
      // The uri is resolved (and saved) only when the coin is first planned, so a resume needs no site URL.
      const uri = resolveUri(rawUri, o.appUrl);
      state!.coins[k] = { role, name, symbol, uri, mint: kp.publicKey.toBase58(), mintSecret: Array.from(kp.secretKey) };
      save(); // saved before anything is signed or sent
    }
    return state!.coins[k];
  };

  type Record = (s: SentStep) => void;
  /** Signs, records the signature (so a lost response or a crash cannot cause a second spend), then broadcasts. */
  async function broadcast(tx: VersionedTransaction, lastValidBlockHeight: number, record: Record): Promise<SentStep> {
    const step = { signature: base58(tx.signatures[0]), lastValidBlockHeight };
    record(step);
    await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    return step;
  }

  async function send(ixs: TransactionInstruction[], units: number, record: Record, extraSigner?: Keypair): Promise<SentStep> {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    let tx = new VersionedTransaction(
      new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs] }).compileToV0Message(),
    );
    if (tx.serialize().length > 1232) throw new GenesisError("A genesis transaction is over 1232 bytes.");
    const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed", replaceRecentBlockhash: false });
    if (sim.value.err) throw new GenesisError(`Simulation failed, nothing sent: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).filter((l) => /Error|failed|insufficient/i.test(l)).slice(-3).join(" ")}`);
    if (extraSigner) tx.sign([extraSigner]);
    [tx] = await signer.signAll([tx]);
    return broadcast(tx, lastValidBlockHeight, record);
  }

  /** Records the step before waiting, so an interrupted run can still find out whether it landed. */
  async function sendStep(coin: GenesisCoinState, key: "create" | "devBuy" | "feeShare", build: (record: Record) => Promise<SentStep>) {
    const step = await build((s) => {
      coin[key] = s;
      save();
    });
    const outcome = await waitForSignature(connection, step);
    if (outcome !== "landed") throw new GenesisError(`${coin.symbol} ${key} ${outcome}: ${step.signature}. Rerun to retry; finished steps are skipped and an unconfirmed one is only resent after its blockhash has expired.`);
    if (key === "create") {
      coin.mintSecret = undefined; // Pump owns the mint now; the key is no longer needed (or wanted) in the journal
      save();
    }
    log(`  ${coin.symbol} ${key} ${step.signature}`);
  }

  /** A buy on a live curve, quoted from its current reserves (others may have bought since the create). */
  async function devBuyInstructions(mint: PublicKey, quoteAmount: BN): Promise<TransactionInstruction[]> {
    const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
    const tokenProgram = (await connection.getAccountInfo(mint, "confirmed"))!.owner;
    const b = await sdk.fetchBuyState(mint, creator, tokenProgram);
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: b.bondingCurve.tokenTotalSupply, bondingCurve: b.bondingCurve, amount: quoteAmount, quoteMint: b.quoteMint });
    return PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: b.bondingCurveAccountInfo, bondingCurve: b.bondingCurve, associatedUserAccountInfo: b.associatedUserAccountInfo, mint, user: creator, amount, quoteAmount, slippage: DEV_BUY_SLIPPAGE_PCT, tokenProgram, quoteTokenProgram: b.quoteTokenProgram });
  }

  /** Exact (address, bps) comparison against the live config: "absent", "match" or "mismatch". */
  async function sharingConfigState(mint: PublicKey, want: { address: PublicKey; shareBps: number }[]): Promise<"absent" | "match" | "mismatch"> {
    const info = await connection.getAccountInfo(feeSharingConfigPda(mint), "confirmed");
    if (!info) return "absent";
    const norm = (l: { address: PublicKey; shareBps: number }[]) => l.map((x) => `${x.address.toBase58()}:${x.shareBps}`).sort().join(",");
    return norm(PUMP_SDK.decodeSharingConfig(info).shareholders) === norm(want) ? "match" : "mismatch";
  }

  /** The Pump bonding curve exists and belongs to Pump: the create really happened (not just a funded address). */
  async function curveExists(mint: PublicKey): Promise<boolean> {
    const info = await connection.getAccountInfo(bondingCurvePda(mint), "confirmed");
    return !!info && info.owner.equals(PUMP_PROGRAM_ID);
  }

  function mintKeypairOf(coin: GenesisCoinState): Keypair {
    if (!coin.mintSecret) throw new GenesisError(`${coin.symbol}: the saved state has no mint key and the coin's curve does not exist. Use a fresh state file.`);
    const kp = Keypair.fromSecretKey(Uint8Array.from(coin.mintSecret));
    if (kp.publicKey.toBase58() !== coin.mint) throw new GenesisError(`${coin.symbol}: the saved mint key does not match its address. The state file is damaged.`);
    return kp;
  }

  // ---- optional: buy the $HIVE the dev buys need, with SOL (off unless buyHiveSol is set) ---------------
  if (pre.fundable) {
    if (!state.fundHive || (await priorOutcome(connection, state.fundHive)) !== "landed") {
      log(`buying $HIVE with ${o.buyHiveSol} SOL (opt-in funding step)`);
      const ixs = await devBuyInstructions(hiveMint, new BN(toBaseUnits(o.buyHiveSol!, 9).toString()));
      const step = await send(ixs, 400_000, (s0) => {
        state!.fundHive = s0;
        save();
      });
      if ((await waitForSignature(connection, step)) !== "landed") throw new GenesisError(`The $HIVE funding buy did not land: ${step.signature}. Rerun to retry.`);
      log(`  fund ${step.signature}`);
    }
  }

  // ---- paired coins ------------------------------------------------------------------------------
  const quoteTokenProgram = await sdk.fetchQuoteTokenProgram(hiveMint);
  if (pre.fundable) {
    // Re-check after the funding buy, still before the first create.
    const post = await genesisPreflight({ ...o, buyHiveSol: undefined, creator, state });
    if (!post.ok) throw new GenesisError(`Still not ready after buying $HIVE, nothing else was signed:\n - ${post.problems.join("\n - ")}`);
  }

  for (const t of config.pairedTokens) {
    const coin = coinFor("paired", t.name, t.symbol, t.uri);
    const mint = new PublicKey(coin.mint);
    const existed = await curveExists(mint);
    const createdNow = !existed && (await priorOutcome(connection, coin.create)) !== "landed";
    log(`paired ${coin.symbol} ${mint.toBase58()}${createdNow ? "" : " (exists)"}`);
    if (createdNow) {
      const plan = await planLaunch({ connection, creator, hiveMint, treasury: vault, treasuryShareBps: t.treasuryShareBps, name: t.name, symbol: t.symbol, uri: coin.uri, initialBuyHive: 0n, slippagePct: slippage, mint: mintKeypairOf(coin) });
      await sendStep(coin, "create", async (rec) => {
        const [signed] = await signer.signAll([plan.createTx]);
        return broadcast(signed, plan.lastValidBlockHeight, rec);
      });
    }
    // Dev buy in its own transaction: create + buy of a $HIVE-quoted coin is over 1232 bytes without a lookup table.
    const devBuyHive = toBaseUnits(t.devBuyHive, 6);
    if (devBuyHive > 0n && (await priorOutcome(connection, coin.devBuy)) !== "landed") {
      await sendStep(coin, "devBuy", async (rec) => send(await devBuyInstructions(mint, new BN(devBuyHive.toString())), 400_000, rec));
    }
    const want = pairedShareholders(creator, vault, t.treasuryShareBps);
    const fees = await sharingConfigState(mint, want);
    if (fees === "mismatch") throw new GenesisError(`${coin.symbol}'s fee sharing exists but differs from the config (${want.map((w) => `${w.address.toBase58()}:${w.shareBps}`).join(", ")}). Stopping: fix it by hand and rerun.`);
    if (fees === "absent") {
      const ixs = await pairedFeeShareInstructions({ creator, mint, hiveMint, quoteTokenProgram, treasury: vault, treasuryShareBps: t.treasuryShareBps });
      await sendStep(coin, "feeShare", (rec) => send(ixs, 300_000, rec));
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
    return [`paired ${r.symbol.padEnd(6)} ${r.mint} (${r.status}; registered: ${r.registered})`, `    mint: https://explorer.solana.com/address/${r.mint}${q}`, `    pump: https://pump.fun/coin/${r.mint}`, ...tx].join("\n");
  });
  return lines.join("\n");
}
