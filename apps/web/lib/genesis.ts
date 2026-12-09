import { bondingCurvePda, feeSharingConfigPda, getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { hiveNeededForDevBuys, pairedShareholders, resolveUri, toBaseUnits, type GenesisConfig } from "./genesis-config";
import { buildHiveFeeShareInstructions, checkHiveMint, hiveFeeStatus, HiveMintError, type HiveFeeStatus, type HiveMintInfo } from "./hive-mint";
import { pairedFeeShareInstructions } from "./launch";

/**
 * Genesis: launch the coins in config/genesis-paired-tokens.json (BEE, HONEY, ...) quoted in an EXISTING $HIVE.
 * $HIVE itself is not launched here: Pip creates it outside Hive (Proxima on Pump.fun, SOL-paired, his own wallet).
 * Shared by the devnet script (keypair signer) and the /launch/genesis admin page (browser wallet).
 *
 * Before anything is saved or signed (`genesisPreflight`): right cluster, right wallet, $HIVE is a live Pump coin that can
 * be a quote token, $HIVE's creator fees go 100% to the fee wallet (or this wallet is $HIVE's creator and can set that now), and
 * the wallet holds enough SOL (and $HIVE for any devBuyHive) for the run.
 *
 * Two wallet approvals in a normal run (each approves a batch with one signAllTransactions):
 *   1. [$HIVE fee sharing -> 100% fee wallet, only when not set yet] + per coin: create_v2 quoted in $HIVE + its fee sharing
 *      (creator/fee wallet; a single 100% shareholder when the fee wallet is the launch wallet, the mainnet case), packed
 *      into as few transactions as fit in 1232 bytes;
 *   2. per coin: the dev buy (devBuySol: one Pump multi-hop swap SOL -> $HIVE -> coin, exact-in), then its fee sharing
 *      when it did not fit next to its create (create_v2 + fee sharing is over 1232 bytes today, found on devnet).
 * Batch 2 needs the coins from batch 1 to exist (a wallet simulates what it signs), hence two approvals, not one.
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
  /** The $HIVE fee-share transaction (100% to the fee wallet), when genesis had to set it. */
  hiveFeeShare?: SentStep;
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
/** Minimum-out tolerance of a devBuySol multi-hop (two curves move: $HIVE and the coin; the other coin's dev buy moves $HIVE too). */
export const MULTI_HOP_SLIPPAGE_PCT = 10;
/** Rent (mint, curve, token accounts, sharing config) and fees per paired coin, plus the $HIVE fee-share step. Estimates; simulation is the real check. */
export const SOL_PER_COIN = 40_000_000n;
export const SOL_FOR_HIVE_FEE_SHARE = 10_000_000n;
const TX_LIMIT = 1232;
const CU_LIMIT = 1_400_000;

export interface GenesisOptions {
  connection: Connection;
  /** The cluster the operator means to use. The run stops before saving or signing anything if the RPC is another cluster. */
  expectedGenesisHash: string;
  signer: GenesisSigner;
  config: GenesisConfig;
  store: GenesisStore;
  /**
   * The fee wallet: a normal wallet (no program, no PDA), on mainnet Pip's dev wallet 73ko..., which is also the launch
   * wallet. $HIVE's creator fees go 100% here, and so do the paired coins' (their whole fee when the fee wallet is the
   * launch wallet, else the treasury share). Pip buys back and burns from it on /admin/burn.
   */
  feeWallet: PublicKey;
  /** The existing $HIVE mint (launched outside Hive). */
  hiveMint: PublicKey;
  appUrl?: string;
  /** Priority fee in micro-lamports per compute unit. Default: 200_000 on mainnet (about 0.0001 SOL per transaction), 0 elsewhere. */
  priorityMicroLamports?: number;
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
  /** $HIVE's fee sharing is not set yet and this wallet will set it in the first approval. */
  hiveFeeShareNeeded: boolean;
  /** $HIVE base units the unrecorded devBuyHive buys need (slippage included) and the wallet holds right now. */
  needHive: bigint;
  haveHive: bigint;
  /** Lamports the rest of the run needs (devBuySol + rent and fees, estimate) and the wallet holds. */
  needSol: bigint;
  haveSol: bigint;
}

/** Lamports a separate fee wallet must hold before genesis: Pump pays $HIVE's SOL fees to it, which fails on an unfunded account. */
export const FEE_WALLET_MIN_LAMPORTS = 1_000_000n;

/**
 * The fee destination must be a plain wallet someone can sign for: on the ed25519 curve (a PDA has no key, so its fees
 * could never be spent), not owned by a program, funded (rent), and not the $HIVE mint. The launch wallet itself (the
 * normal case: 73ko launches and receives) passes trivially. Splits are permanent once set, so this runs before signing.
 */
export async function feeWalletProblems(connection: Connection, feeWallet: PublicKey, creator: PublicKey, hiveMint: PublicKey): Promise<string[]> {
  const out: string[] = [];
  const w = feeWallet.toBase58();
  if (feeWallet.equals(creator)) return out; // the connected launch wallet: a funded wallet with a key by definition
  if (!PublicKey.isOnCurve(feeWallet.toBytes())) out.push(`The fee wallet ${w} is a program address (PDA), not a wallet with a key: its fees could never be spent. Set NEXT_PUBLIC_HIVE_FEE_WALLET to a real wallet (normally the launch wallet).`);
  if (feeWallet.equals(hiveMint)) out.push("The fee wallet is the $HIVE mint address.");
  const info = await connection.getAccountInfo(feeWallet, "confirmed");
  if (info && (!info.owner.equals(SystemProgram.programId) || info.data.length > 0 || info.executable)) out.push(`The fee wallet ${w} is owned by program ${info.owner.toBase58()}, not a plain wallet.`);
  const bal = BigInt(await connection.getBalance(feeWallet, "confirmed"));
  if (bal < FEE_WALLET_MIN_LAMPORTS) out.push(`The fee wallet ${w} holds ${fmtSol(bal)} SOL. Send it at least 0.01 SOL first (Pump cannot pay SOL fees to an unfunded account).`);
  return out;
}

/** Read-only. Everything that can be checked before the first signature, as a list of problems (never throws on a finding). */
export async function genesisPreflight(o: Pick<GenesisOptions, "connection" | "expectedGenesisHash" | "config" | "feeWallet" | "hiveMint"> & { creator: PublicKey; state?: GenesisState | null }): Promise<GenesisPreflight> {
  const { connection, config, feeWallet, hiveMint, creator } = o;
  const problems: string[] = [];
  const out: GenesisPreflight = { ok: false, problems, network: null, hiveFeeShareNeeded: false, needHive: 0n, haveHive: 0n, needSol: 0n, haveSol: 0n };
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
  problems.push(...(await feeWalletProblems(connection, feeWallet, creator, hiveMint)));

  try {
    out.hive = await checkHiveMint(connection, hiveMint);
  } catch (e) {
    problems.push(e instanceof HiveMintError ? e.message : `Could not read $HIVE: ${e instanceof Error ? e.message : String(e)}`);
    return out;
  }
  const wantCreator = net ? config.hive.creator[net] : undefined;
  try {
    out.fee = await hiveFeeStatus(connection, hiveMint, feeWallet, wantCreator ? new PublicKey(wantCreator) : undefined);
    if (out.fee.state === "match") {
      if (out.fee.adminIsExpectedCreator === false) problems.push(`$HIVE's fee sharing is controlled by ${out.fee.admin}, not the expected creator wallet ${wantCreator}.`);
    } else {
      // Not set yet: the connected wallet sets it in the first approval, if it is the wallet allowed to.
      const me = creator.toBase58();
      const can = out.fee.state === "absent" ? out.fee.curveCreator === me : out.fee.admin === me && !out.fee.adminRevoked;
      if (wantCreator && wantCreator !== me) problems.push(`$HIVE's fee sharing is not set to the fee wallet yet, and only the $HIVE creator ${wantCreator} may set it. Connect that wallet.`);
      else if (!can) problems.push(`$HIVE's creator fees do not go 100% to the fee wallet yet, and the connected wallet cannot set that (${out.fee.detail}). Connect $HIVE's creator wallet.`);
      else if (out.hive.stage !== "curve") problems.push("$HIVE has graduated: set its fee sharing (100% to the fee wallet) on pump.fun first, then come back.");
      else out.hiveFeeShareNeeded = true;
    }
  } catch (e) {
    problems.push(`Could not read $HIVE's fee sharing: ${e instanceof Error ? e.message : String(e)}`);
  }

  const done = (t: { symbol: string }) => !!o.state?.coins[keyOf("paired", t.symbol)]?.devBuy;
  // $HIVE the wallet needs for devBuyHive buys not recorded yet.
  const pendingHive = config.pairedTokens.filter((t) => toBaseUnits(t.devBuyHive, 6) > 0n && !done(t));
  out.needHive = hiveNeededForDevBuys({ ...config, pairedTokens: pendingHive }, DEV_BUY_SLIPPAGE_PCT);
  if (out.needHive > 0n) {
    const prog = new PublicKey(out.hive.tokenProgram);
    const bal = await connection.getTokenAccountBalance(getAssociatedTokenAddressSync(hiveMint, creator, false, prog), "confirmed").catch(() => null);
    out.haveHive = BigInt(bal?.value.amount ?? "0");
    if (out.haveHive < out.needHive) problems.push(`The devBuyHive buys need ${out.needHive} $HIVE base units (slippage included) and ${creator.toBase58()} holds ${out.haveHive}. Buy $HIVE with this wallet, or use devBuySol instead, and rerun.`);
  }
  // SOL: devBuySol buys not recorded yet, plus rent and fees for coins not created yet, plus the $HIVE fee share.
  const notCreated = config.pairedTokens.filter((t) => !o.state?.coins[keyOf("paired", t.symbol)]?.create).length;
  out.needSol = config.pairedTokens.filter((t) => !done(t)).reduce((s, t) => s + toBaseUnits(t.devBuySol, 9), 0n) + BigInt(notCreated) * SOL_PER_COIN + (out.hiveFeeShareNeeded ? SOL_FOR_HIVE_FEE_SHARE : 0n);
  out.haveSol = BigInt(await connection.getBalance(creator, "confirmed"));
  if (out.haveSol < out.needSol) problems.push(`This run needs about ${fmtSol(out.needSol)} SOL (dev buys, rent and fees) and ${creator.toBase58()} holds ${fmtSol(out.haveSol)} SOL. Add SOL and rerun.`);
  out.ok = problems.length === 0;
  return out;
}

export const fmtSol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(4).replace(/\.?0+$/, "");

/** One transaction's worth of work: instructions, compute budget, extra signers, and the journal fields it completes. */
interface Job {
  label: string;
  ixs: TransactionInstruction[];
  units: number;
  signers: Keypair[];
  records: ((s: SentStep) => void)[];
  /** Runs once the transaction has landed. */
  after?: () => void;
}

export async function runGenesis(o: GenesisOptions): Promise<GenesisReportRow[]> {
  const { connection, signer, config, store, feeWallet, hiveMint } = o;
  const log = o.log ?? (() => {});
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
  if (!pre.ok) throw new GenesisError(`Preflight failed, nothing was signed:\n - ${pre.problems.join("\n - ")}`);
  log(`$HIVE ${hiveMint.toBase58()} (${pre.hive!.stage}); fee sharing: ${pre.hiveFeeShareNeeded ? "not set yet, set in approval 1" : `-> fee wallet (${pre.fee!.admin ?? "?"} controls it)`}`);
  state ??= { version: 1, genesisHash, creator: creator.toBase58(), coins: {} };
  state.hiveMint = hiveMint.toBase58();
  const save = () => store.save(state!);
  save();
  const quoteTokenProgram = new PublicKey(pre.hive!.tokenProgram);

  const coinFor = (name: string, symbol: string, rawUri: string): GenesisCoinState => {
    const k = keyOf("paired", symbol);
    const prior = state!.coins[k];
    if (prior) {
      // A resume must execute the plan that was planned, not a config edited since.
      const drift = prior.name !== name || (!rawUri.startsWith("/") || o.appUrl ? prior.uri !== resolveUri(rawUri, o.appUrl) : false);
      if (drift) throw new GenesisError(`${symbol}: the config changed since this coin was planned (name or metadata uri). Restore the old values or start with a fresh state file.`);
    } else {
      const kp = Keypair.generate();
      // The uri is resolved (and saved) only when the coin is first planned, so a resume needs no site URL.
      const uri = resolveUri(rawUri, o.appUrl);
      state!.coins[k] = { role: "paired", name, symbol, uri, mint: kp.publicKey.toBase58(), mintSecret: Array.from(kp.secretKey) };
      save(); // saved before anything is signed or sent
    }
    return state!.coins[k];
  };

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

  const recordTo = (coin: GenesisCoinState | null, key: "create" | "devBuy" | "feeShare" | "hiveFeeShare") => (s: SentStep) => {
    if (coin && key !== "hiveFeeShare") coin[key] = s;
    else state!.hiveFeeShare = s;
    save();
  };

  async function createInstructions(coin: GenesisCoinState): Promise<TransactionInstruction[]> {
    const global = await sdk.fetchGlobal();
    const pumpQuote = await sdk.fetchPumpQuote(hiveMint, { global });
    if (!pumpQuote) throw new GenesisError("$HIVE has no Pump bonding curve on this network.");
    return [await PUMP_SDK.createV2Instruction({ mint: new PublicKey(coin.mint), name: coin.name, symbol: coin.symbol, uri: coin.uri, creator, user: creator, mayhemMode: false, quoteMint: hiveMint, quoteTokenProgram, pumpQuote: pumpQuote.accounts })];
  }

  /**
   * devBuySol: SOL -> $HIVE -> coin in one exact-in multi-hop swap; the route (curve or PumpSwap for $HIVE) is resolved from
   * the chain. `solBefore` = SOL that earlier dev buys in the same batch will have spent on $HIVE first: their $HIVE buys
   * move its price, so the minimum out is scaled by how much less $HIVE this buy gets after them (simulated, any venue).
   */
  async function multiHopDevBuy(mint: PublicKey, lamports: bigint, solBefore: bigint): Promise<TransactionInstruction[]> {
    const hops = await sdk.resolveMultiHopRoute([NATIVE_MINT, hiveMint, mint], "buy");
    const amountIn = new BN(lamports.toString());
    const out = await sdk.simulateMultiHopSwap({ user: creator, hops, side: "buy", amountIn });
    let minOut = out.muln(100 - MULTI_HOP_SLIPPAGE_PCT).divn(100);
    if (solBefore > 0n) {
      const hiveHop = await sdk.resolveMultiHopRoute([NATIVE_MINT, hiveMint], "buy");
      const hiveFor = (l: bigint) => sdk.simulateMultiHopSwap({ user: creator, hops: hiveHop, side: "buy", amountIn: new BN(l.toString()) });
      const [alone, before, both] = await Promise.all([hiveFor(lamports), hiveFor(solBefore), hiveFor(solBefore + lamports)]);
      minOut = minOut.mul(both.sub(before)).div(alone);
    }
    return PUMP_SDK.multiHopSwapInstructions({ user: creator, hops, side: "buy", amountIn, minAmountOut: minOut });
  }

  /** devBuyHive: a buy paid with $HIVE the wallet holds, quoted from the curve's current reserves. */
  async function hiveDevBuy(mint: PublicKey, quoteAmount: BN): Promise<TransactionInstruction[]> {
    const [global, feeConfig] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig()]);
    const tokenProgram = (await connection.getAccountInfo(mint, "confirmed"))!.owner;
    const b = await sdk.fetchBuyState(mint, creator, tokenProgram);
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: b.bondingCurve.tokenTotalSupply, bondingCurve: b.bondingCurve, amount: quoteAmount, quoteMint: b.quoteMint });
    return PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: b.bondingCurveAccountInfo, bondingCurve: b.bondingCurve, associatedUserAccountInfo: b.associatedUserAccountInfo, mint, user: creator, amount, quoteAmount, slippage: DEV_BUY_SLIPPAGE_PCT, tokenProgram, quoteTokenProgram: b.quoteTokenProgram });
  }

  const priority = o.priorityMicroLamports ?? (pre.network === "mainnet-beta" ? 200_000 : 0);
  const budgetIxs = (units: number) => [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(units, CU_LIMIT) }), ...(priority > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority })] : [])];
  const message = (ixs: TransactionInstruction[], units: number, blockhash: string) =>
    new VersionedTransaction(new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [...budgetIxs(units), ...ixs] }).compileToV0Message());
  const sizeOf = (ixs: TransactionInstruction[], units: number) => {
    try {
      return message(ixs, units, PublicKey.default.toBase58()).serialize().length;
    } catch {
      return Infinity; // web3.js throws while encoding an oversized message
    }
  };
  const merge = (a: Job, b: Job): Job => ({ label: `${a.label} + ${b.label}`, ixs: [...a.ixs, ...b.ixs], units: a.units + b.units, signers: [...a.signers, ...b.signers], records: [...a.records, ...b.records], after: () => (a.after?.(), b.after?.()) });
  const fits = (j: Job) => sizeOf(j.ixs, j.units) <= TX_LIMIT && j.units <= CU_LIMIT;
  /** Greedy: neighbours share a transaction while it stays under 1232 bytes and the compute limit. */
  function pack(jobs: Job[]): Job[] {
    const out: Job[] = [];
    for (const j of jobs) {
      if (!fits(j)) throw new GenesisError(`${j.label} does not fit in one transaction (over 1232 bytes).`);
      const last = out[out.length - 1];
      if (last && fits(merge(last, j))) out[out.length - 1] = merge(last, j);
      else out.push(j);
    }
    return out;
  }

  let approvals = 0;
  /**
   * One wallet approval for the whole batch: simulate every transaction (each is independent of the others in its batch),
   * sign them all at once, then per transaction: record the signature, broadcast, wait. A failure stops the batch; the
   * transactions after it were never broadcast or recorded, so a rerun simply rebuilds them.
   */
  async function runBatch(name: string, jobs: Job[]) {
    if (!jobs.length) return;
    const packed = pack(jobs);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const txs = packed.map((j) => message(j.ixs, j.units, blockhash));
    for (const [n, tx] of txs.entries()) {
      const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed", replaceRecentBlockhash: false });
      if (sim.value.err) throw new GenesisError(`${packed[n].label}: simulation failed, nothing was signed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).filter((l) => /Error|failed|insufficient/i.test(l)).slice(-3).join(" ")}`);
      if (packed[n].signers.length) tx.sign(packed[n].signers);
    }
    log(`approval ${++approvals} (${name}): ${packed.length} transaction${packed.length > 1 ? "s" : ""}: ${packed.map((j, n) => `${j.label} [${txs[n].serialize().length} B]`).join(" | ")}`);
    const signed = await signer.signAll(txs);
    for (const [n, tx] of signed.entries()) {
      const step = { signature: base58(tx.signatures[0]), lastValidBlockHeight };
      for (const r of packed[n].records) r(step); // recorded before broadcast: a lost response cannot lead to a second spend
      await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
      const outcome = await waitForSignature(connection, step);
      if (outcome !== "landed") throw new GenesisError(`${packed[n].label} ${outcome}: ${step.signature}. Rerun to retry; finished steps are skipped and an unconfirmed one is only resent after its blockhash has expired.`);
      packed[n].after?.();
      save();
      log(`  ${packed[n].label}: ${step.signature}`);
    }
  }

  // ---- resolve where each coin stands (chain first, journal second) -------------------------------------------------
  type Plan = { t: (typeof config.pairedTokens)[number]; coin: GenesisCoinState; mint: PublicKey; existed: boolean; needCreate: boolean; fee: "absent" | "match" | "mismatch"; needDevBuy: boolean };
  const plans: Plan[] = [];
  for (const t of config.pairedTokens) {
    const coin = coinFor(t.name, t.symbol, t.uri);
    const mint = new PublicKey(coin.mint);
    const existed = await curveExists(mint);
    const needCreate = !existed && (await priorOutcome(connection, coin.create)) !== "landed";
    const want = pairedShareholders(creator, feeWallet, t.treasuryShareBps);
    const fee = needCreate ? "absent" : await sharingConfigState(mint, want);
    if (fee === "mismatch") throw new GenesisError(`${coin.symbol}'s fee sharing exists but differs from the config (${want.map((w) => `${w.address.toBase58()}:${w.shareBps}`).join(", ")}). Stopping: fix it by hand and rerun.`);
    const devBuy = toBaseUnits(t.devBuySol, 9) > 0n || toBaseUnits(t.devBuyHive, 6) > 0n;
    const needDevBuy = devBuy && (await priorOutcome(connection, coin.devBuy)) !== "landed";
    log(`paired ${coin.symbol} ${mint.toBase58()}${existed ? " (exists)" : ""}`);
    plans.push({ t, coin, mint, existed, needCreate, fee, needDevBuy });
  }
  if (pre.hiveFeeShareNeeded && (await priorOutcome(connection, state.hiveFeeShare)) === "landed") pre.hiveFeeShareNeeded = false;

  // ---- approval 1: $HIVE fee sharing (if needed) + creates, each with its fee sharing when it fits -----------------
  const batch1: Job[] = [];
  const deferredFee = new Set<string>();
  if (pre.hiveFeeShareNeeded) {
    const ixs = await buildHiveFeeShareInstructions(connection, hiveMint, creator, feeWallet);
    if (ixs.length) batch1.push({ label: "$HIVE fee sharing -> 100% fee wallet", ixs, units: 300_000, signers: [], records: [recordTo(null, "hiveFeeShare")] });
  }
  for (const p of plans.filter((x) => x.needCreate)) {
    const create: Job = { label: `${p.coin.symbol} create`, ixs: await createInstructions(p.coin), units: 300_000, signers: [mintKeypairOf(p.coin)], records: [recordTo(p.coin, "create")], after: () => (p.coin.mintSecret = undefined) };
    const fee: Job = { label: `${p.coin.symbol} fee sharing`, ixs: await pairedFeeShareInstructions({ creator, mint: p.mint, hiveMint, quoteTokenProgram, treasury: feeWallet, treasuryShareBps: p.t.treasuryShareBps }), units: 300_000, signers: [], records: [recordTo(p.coin, "feeShare")] };
    // Fee sharing can only ride with its create (the coin must exist when the wallet simulates it); else approval 2.
    if (fits(merge(create, fee))) batch1.push(merge(create, fee));
    else {
      const n = sizeOf(merge(create, fee).ixs, 600_000);
      log(`  ${p.coin.symbol}: create + fee sharing in one transaction would be ${n === Infinity ? "well over" : `${n} bytes, over`} the 1232-byte limit: its fee sharing goes to approval 2`);
      batch1.push(create);
      deferredFee.add(p.coin.symbol);
    }
  }
  await runBatch("fee sharing and creates", batch1);

  // ---- approval 2: dev buys, then fee sharing that did not fit with its create --------------------------------------
  const batch2: Job[] = [];
  let solBefore = 0n;
  for (const p of plans) {
    if (p.needCreate && !(await curveExists(p.mint))) throw new GenesisError(`${p.coin.symbol}: the curve does not exist after its create. Rerun.`);
    const feeNow = deferredFee.has(p.coin.symbol) ? "absent" : p.needCreate ? "match" : p.fee;
    // Dev buy BEFORE fee sharing in the same batch: setting fee sharing changes the curve's creator (to the sharing config),
    // which would invalidate a dev buy built before it lands. The fee-sharing transaction starts with a sweep, so the dev
    // buy's creator fee is split creator/fee wallet like every later one.
    if (p.needDevBuy) {
      const sol = toBaseUnits(p.t.devBuySol, 9);
      const ixs = sol > 0n ? await multiHopDevBuy(p.mint, sol, solBefore) : await hiveDevBuy(p.mint, new BN(toBaseUnits(p.t.devBuyHive, 6).toString()));
      solBefore += sol;
      batch2.push({ label: sol > 0n ? `${p.coin.symbol} dev buy (${p.t.devBuySol} SOL -> $HIVE -> ${p.coin.symbol})` : `${p.coin.symbol} dev buy (${p.t.devBuyHive} $HIVE)`, ixs, units: sol > 0n ? 600_000 : 400_000, signers: [], records: [recordTo(p.coin, "devBuy")] });
    }
    if (feeNow === "absent") batch2.push({ label: `${p.coin.symbol} fee sharing`, ixs: await pairedFeeShareInstructions({ creator, mint: p.mint, hiveMint, quoteTokenProgram, treasury: feeWallet, treasuryShareBps: p.t.treasuryShareBps }), units: 300_000, signers: [], records: [recordTo(p.coin, "feeShare")] });
  }
  await runBatch("dev buys", batch2);

  // ---- verify and register ---------------------------------------------------------------------------------------------
  const rows: GenesisReportRow[] = [];
  for (const p of plans) {
    const want = pairedShareholders(creator, feeWallet, p.t.treasuryShareBps);
    if ((await sharingConfigState(p.mint, want)) !== "match") throw new GenesisError(`${p.coin.symbol}: fee sharing is not ${want.map((w) => `${w.address.toBase58()}:${w.shareBps}`).join(", ")} after the run. Rerun.`);
    if (!p.coin.registered && o.register && p.coin.create) {
      p.coin.registered = await o.register({ mint: p.coin.mint, signature: p.coin.create.signature, name: p.coin.name, symbol: p.coin.symbol, uri: p.coin.uri });
      save();
    }
    rows.push({ role: "paired", name: p.coin.name, symbol: p.coin.symbol, mint: p.coin.mint, status: p.needCreate ? "created" : "existed", signatures: { create: p.coin.create?.signature, devBuy: p.coin.devBuy?.signature, feeShare: p.coin.feeShare?.signature }, registered: o.register ? !!p.coin.registered : "skipped" });
  }
  log(`wallet approvals this run: ${approvals}`);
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
