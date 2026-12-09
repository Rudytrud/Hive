import { bondingCurvePda, feeSharingConfigPda, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { createBurnCheckedInstruction, getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { allocate, DEFAULT_ALLOCATION, type AllocationConfig } from "@hive/shared";
import { base58, waitForSignature } from "./genesis";

/**
 * /admin/burn: buyback and burn from the fee wallet (Pip's dev wallet 73ko...), signed in his own browser wallet. There is
 * no program and no bot: the page only builds transactions for the connected wallet, which must be the fee wallet.
 *
 *  1. Claim: Pump creator-fee distribution for $HIVE and every launchpad coin whose sharing config pays the fee wallet
 *     (permissionless; the fee wallet pays the transaction fee). Each mint is simulated first to measure what it pays.
 *  2. Suggested budget, the pre-wallet intent: 100% of $HIVE's creator fees (SOL) + the treasury share (20%) of each
 *     launchpad coin's creator fees (paid in $HIVE). For BEE/HONEY the fee wallet gets 100% of their fees, so 20% of that;
 *     for a site launch it gets only the 20% treasury share, so all of it. Editable on the page.
 *  3. Split (the vault program's rule, `allocate`): 50% buys and burns $HIVE; the other 50% buys and burns the top-3
 *     launchpad coins (3: 16.67% each, 2: 25% each, 1: 50%, 0: that half is not spent), rounding dust to $HIVE. The same
 *     split applies to the SOL budget and to the $HIVE budget.
 *  4. Transactions, each self-contained so a wallet can simulate all of them before any lands (one approval):
 *     - $HIVE: SOL -> $HIVE swap + burn, and the $HIVE budget's half burned directly;
 *     - each target: SOL -> $HIVE -> coin (one Pump multi-hop) + burn, and $HIVE -> coin + burn;
 *     packed into as few transactions as fit 1232 bytes. Swaps are exact-in, so each burn is the swap's guaranteed
 *     minimum out; the slippage margin (what the swap paid above its minimum) stays in the wallet and the page offers to
 *     burn it in one more small transaction afterwards (`leftoverJobs`).
 */

export const SOL = "So11111111111111111111111111111111111111112";
export const TX_LIMIT = 1232;
export const CU_LIMIT = 1_400_000;
/** Default treasury share of a launchpad coin's creator fees (genesis config treasuryShareBps). */
export const TREASURY_SHARE_BPS = 2000;

export interface FeeSource {
  mint: string;
  label: string;
  /** "hive": $HIVE itself (100% counts); "coin": a launchpad coin quoted in $HIVE (treasury share counts). */
  kind: "hive" | "coin";
  /** The fee wallet's share in the coin's sharing config. */
  shareBps: number;
  /** Lamports / $HIVE base units this distribution pays the fee wallet (SOL: Pump's distributable amount x share). */
  solGain: bigint;
  hiveGain: bigint;
  /** Simulated change of the wallet's SOL in the claim, transaction fee and any rent the claim pays included. */
  solNet: bigint;
  /** What counts toward the burn budget. */
  budgetSol: bigint;
  budgetHive: bigint;
  ixs: TransactionInstruction[];
  skipped?: string;
  /** True when several coins share one creator vault and the amount cannot be split. */
  pooled?: boolean;
  /** Why the row is one total instead of a per-coin figure. */
  note?: string;
}

export interface Job {
  label: string;
  ixs: TransactionInstruction[];
  units: number;
  /** Burns this job does: mint -> amount. */
  burns: Record<string, bigint>;
  /** Tokens leaving the wallet in this job other than burns of what it bought: $HIVE burned from holdings, $HIVE swapped. */
  direct?: Record<string, bigint>;
}

export interface BurnPlan {
  targets: string[];
  sol: { hive: bigint; targets: bigint[]; unspent: bigint };
  hive: { hive: bigint; targets: bigint[]; unspent: bigint };
}

/** Pure: how `sol` lamports and `hive` base units split between $HIVE and the targets (top 3, in rank order). */
export function planBurn(sol: bigint, hive: bigint, targets: string[], allocation: AllocationConfig = DEFAULT_ALLOCATION): BurnPlan {
  const s = allocate(sol, targets.length, allocation);
  const h = allocate(hive, targets.length, allocation);
  return { targets, sol: { hive: s.hive, targets: s.targets, unspent: s.carried }, hive: { hive: h.hive, targets: h.targets, unspent: h.carried } };
}

/** SOL quote on a Pump curve is either the zero key or wrapped SOL. */
export function isSolQuote(quote: PublicKey): boolean {
  return quote.equals(PublicKey.default) || quote.equals(NATIVE_MINT);
}

/**
 * Suggested burn budget for one creator vault that several coins share.
 * A SOL vault holds $HIVE's own fees (it is SOL-quoted), so all of it counts.
 * A $HIVE vault holds the paired coins' fees and cannot be split per coin, so the
 * suggestion is the treasury share of the whole vault. The page leaves the amount editable.
 */
export function pooledBudget(kind: "sol" | "hive" | "other", amount: bigint, treasuryShareBps = TREASURY_SHARE_BPS) {
  const gain = amount > 0n ? amount : 0n;
  if (kind === "sol") return { budgetSol: gain, budgetHive: 0n };
  if (kind === "hive") return { budgetSol: 0n, budgetHive: (gain * BigInt(treasuryShareBps)) / 10_000n };
  return { budgetSol: 0n, budgetHive: 0n };
}

/** Pure: the part of a distribution that counts toward the burn budget. */
export function budgetOf(kind: "hive" | "coin", shareBps: number, solGain: bigint, hiveGain: bigint, treasuryShareBps = TREASURY_SHARE_BPS) {
  if (kind === "hive") return { budgetSol: solGain > 0n ? solGain : 0n, budgetHive: hiveGain > 0n ? hiveGain : 0n };
  // The fee wallet received shareBps of the coin's fees; the treasury's part of the whole fee is treasuryShareBps.
  const counted = BigInt(Math.min(shareBps, treasuryShareBps));
  const part = (x: bigint) => (x > 0n && shareBps > 0 ? (x * counted) / BigInt(shareBps) : 0n);
  return { budgetSol: part(solGain), budgetHive: part(hiveGain) };
}

/** Pure: lamports left after keeping `reserve`, capped at `requested` (null = all of it). */
export function spendable(balance: bigint, reserve: bigint, requested: bigint | null): bigint {
  const free = balance > reserve ? balance - reserve : 0n;
  return requested === null || requested > free ? free : requested < 0n ? 0n : requested;
}

const withBudget = (ixs: TransactionInstruction[], units: number, priority: number) => [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(units, CU_LIMIT) }), ...(priority > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority })] : []), ...ixs];
export function toTx(payer: PublicKey, job: Job, blockhash: string, priority: number) {
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: withBudget(job.ixs, job.units, priority) }).compileToV0Message());
}
export function sizeOf(payer: PublicKey, job: Job, priority: number): number {
  try {
    return toTx(payer, job, PublicKey.default.toBase58(), priority).serialize().length;
  } catch {
    return Infinity; // web3.js throws on an oversized message
  }
}
const merge = (a: Job, b: Job): Job => {
  const sum = (x: Record<string, bigint> = {}, y: Record<string, bigint> = {}) => {
    const o = { ...x };
    for (const [m, v] of Object.entries(y)) o[m] = (o[m] ?? 0n) + v;
    return o;
  };
  return { label: `${a.label} + ${b.label}`, ixs: [...a.ixs, ...b.ixs], units: a.units + b.units, burns: sum(a.burns, b.burns), direct: sum(a.direct, b.direct) };
};
/** Greedy: neighbours share a transaction while it stays under 1232 bytes and the compute limit. */
export function pack(payer: PublicKey, jobs: Job[], priority = 0): Job[] {
  const fits = (j: Job) => sizeOf(payer, j, priority) <= TX_LIMIT && j.units <= CU_LIMIT;
  const out: Job[] = [];
  for (const j of jobs) {
    if (!fits(j)) throw new Error(`${j.label} does not fit in one transaction (over ${TX_LIMIT} bytes).`);
    const last = out[out.length - 1];
    if (last && fits(merge(last, j))) out[out.length - 1] = merge(last, j);
    else out.push(j);
  }
  return out;
}

export class BurnBuilder {
  readonly sdk: OnlinePumpSdk;
  private programs = new Map<string, { program: PublicKey; decimals: number }>();
  constructor(
    readonly connection: Connection,
    readonly wallet: PublicKey,
    readonly hiveMint: PublicKey,
    readonly slippageBps = 100,
  ) {
    this.sdk = new OnlinePumpSdk(connection);
  }

  async mintInfo(mint: PublicKey) {
    const k = mint.toBase58();
    const hit = this.programs.get(k);
    if (hit) return hit;
    const info = await this.connection.getAccountInfo(mint, "confirmed");
    if (!info) throw new Error(`mint ${k} not found`);
    const v = { program: info.owner, decimals: info.data[44] };
    this.programs.set(k, v);
    return v;
  }
  async ata(mint: PublicKey) {
    return getAssociatedTokenAddressSync(mint, this.wallet, false, (await this.mintInfo(mint)).program);
  }
  async tokenBalance(mint: PublicKey): Promise<bigint> {
    const bal = await this.connection.getTokenAccountBalance(await this.ata(mint), "confirmed").catch(() => null);
    return BigInt(bal?.value.amount ?? "0");
  }
  async solBalance(): Promise<bigint> {
    return BigInt(await this.connection.getBalance(this.wallet, "confirmed"));
  }

  /** The curve's quote mint, or null when the coin is not a Pump curve yet. SOL is normalized to wrapped SOL. */
  async curveQuote(mint: PublicKey): Promise<PublicKey | null> {
    const curve = await this.connection.getAccountInfo(bondingCurvePda(mint), "confirmed");
    if (!curve || !curve.owner.equals(PUMP_PROGRAM_ID)) return null;
    const quote = PUMP_SDK.decodeBondingCurve(curve).quoteMint;
    return isSolQuote(quote) ? NATIVE_MINT : quote;
  }

  /**
   * One row per claim. A coin with fee sharing is claimed on its own. Coins with no sharing config
   * pay the creator's vault for their quote mint, and every coin on that quote shares the one vault,
   * so they become a single row. The quote mint is read from the curve, not assumed.
   */
  async claimSources(coins: { mint: PublicKey; label: string }[], treasuryShareBps = TREASURY_SHARE_BPS): Promise<FeeSource[]> {
    const pools = new Map<string, { quote: PublicKey; kind: "sol" | "hive" | "other"; labels: string[] }>();
    const out: FeeSource[] = [];
    for (const c of coins) {
      const quote = await this.curveQuote(c.mint);
      if (!quote) {
        out.push({ mint: c.mint.toBase58(), label: c.label, kind: c.mint.equals(this.hiveMint) ? "hive" : "coin", shareBps: 0, solGain: 0n, hiveGain: 0n, solNet: 0n, budgetSol: 0n, budgetHive: 0n, ixs: [], skipped: "not on Pump yet" });
        continue;
      }
      const cfg = await this.connection.getAccountInfo(feeSharingConfigPda(c.mint), "confirmed");
      if (cfg) {
        out.push(await this.feeSource(c.mint, c.label, treasuryShareBps));
        continue;
      }
      const kind: "sol" | "hive" | "other" = quote.equals(NATIVE_MINT) ? "sol" : quote.equals(this.hiveMint) ? "hive" : "other";
      const key = quote.toBase58();
      const g = pools.get(key) ?? { quote, kind, labels: [] };
      g.labels.push(c.label);
      pools.set(key, g);
    }
    for (const g of pools.values()) out.push(await this.pooledSource(g, treasuryShareBps));
    return out;
  }

  /** Claim the creator vault for one quote mint. The total covers every coin in `labels`. */
  private async pooledSource(g: { quote: PublicKey; kind: "sol" | "hive" | "other"; labels: string[] }, treasuryShareBps: number): Promise<FeeSource> {
    const label = g.labels.join(" + ");
    const quoteName = g.kind === "sol" ? "SOL" : g.kind === "hive" ? "$HIVE" : g.quote.toBase58();
    const note = `${label} ${g.labels.length === 1 ? "has" : "have"} no fee-sharing config, so creator fees sit in one ${quoteName} vault for this wallet. Pump cannot split that total per coin.`;
    const base: FeeSource = { mint: `vault:${g.quote.toBase58()}`, label, kind: g.kind === "hive" ? "coin" : "hive", shareBps: 0, solGain: 0n, hiveGain: 0n, solNet: 0n, budgetSol: 0n, budgetHive: 0n, ixs: [], pooled: true, note };
    let total = 0n;
    try {
      const rows = await this.sdk.getCreatorVaultQuoteBalances(this.wallet, g.kind === "sol" ? [] : [g.quote]);
      const row = rows.find((r) => r.mint.equals(g.quote));
      total = BigInt(row?.total.toString() ?? "0");
    } catch (e) {
      return { ...base, skipped: `creator vault could not be read: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
    }
    if (total <= 0n) return { ...base, skipped: "nothing in the creator vault" };
    let ixs: TransactionInstruction[];
    try {
      ixs = g.kind === "sol"
        ? await this.sdk.collectCoinCreatorFeeInstructions(this.wallet)
        : await this.sdk.collectCoinCreatorFeeV2Instructions(this.wallet, g.quote, (await this.mintInfo(g.quote)).program, this.wallet);
    } catch (e) {
      return { ...base, skipped: `cannot claim the vault: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
    }
    const solGain = g.kind === "sol" ? total : 0n;
    const hiveGain = g.kind === "hive" ? total : 0n;
    return { ...base, solGain, hiveGain, ...pooledBudget(g.kind, total, treasuryShareBps), ixs, note: g.kind === "hive" ? `${note} The suggestion is ${treasuryShareBps / 100}% of the vault.` : g.kind === "sol" ? `${note} The suggestion is the whole SOL vault, which is where $HIVE's fees land.` : note };
  }

  /** What distributing `mint`'s creator fees would pay the fee wallet now (simulated), with the instructions. */
  async feeSource(mint: PublicKey, label: string, treasuryShareBps = TREASURY_SHARE_BPS): Promise<FeeSource> {
    const kind = mint.equals(this.hiveMint) ? "hive" : "coin";
    const base = { mint: mint.toBase58(), label, kind, shareBps: 0, solGain: 0n, hiveGain: 0n, solNet: 0n, budgetSol: 0n, budgetHive: 0n, ixs: [] } as FeeSource;
    const cfgInfo = await this.connection.getAccountInfo(feeSharingConfigPda(mint), "confirmed");
    if (!cfgInfo) return { ...base, skipped: "no fee sharing config (fees go to the coin's creator directly)" };
    const me = PUMP_SDK.decodeSharingConfig(cfgInfo).shareholders.find((s) => s.address.equals(this.wallet));
    if (!me) return { ...base, skipped: "the fee wallet is not a shareholder" };
    base.shareBps = me.shareBps;
    const curve = await this.connection.getAccountInfo(bondingCurvePda(mint), "confirmed");
    if (!curve || !curve.owner.equals(PUMP_PROGRAM_ID)) return { ...base, skipped: "no Pump curve" };
    const q = PUMP_SDK.decodeBondingCurve(curve).quoteMint;
    const isSol = q.equals(PublicKey.default) || q.equals(NATIVE_MINT);
    if (kind === "coin" && !q.equals(this.hiveMint)) return { ...base, skipped: "not quoted in $HIVE" };
    let ixs: TransactionInstruction[];
    try {
      ixs = (await this.sdk.buildDistributeCreatorFeesInstructions(mint, isSol ? { payer: this.wallet } : { quoteMint: q, payer: this.wallet })).instructions;
    } catch (e) {
      return { ...base, skipped: `cannot distribute: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
    }
    if (!ixs.length) return { ...base, skipped: "nothing to distribute" };
    const hiveAta = await this.ata(this.hiveMint);
    const job: Job = { label: "claim", ixs, units: 400_000, burns: {} };
    const tx = toTx(this.wallet, job, PublicKey.default.toBase58(), 0);
    const before = await this.connection.getMultipleAccountsInfo([this.wallet, hiveAta], "confirmed");
    const sim = await this.connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [this.wallet.toBase58(), hiveAta.toBase58()] } });
    if (sim.value.err) return { ...base, skipped: `nothing to claim (${JSON.stringify(sim.value.err)})` };
    const [solAfter, hiveAfter] = sim.value.accounts ?? [];
    const amountOf = (d: Buffer | null | undefined) => (d && d.length >= 72 ? d.readBigUInt64LE(64) : 0n);
    const solNet = BigInt(solAfter?.lamports ?? 0) - BigInt(before[0]?.lamports ?? 0);
    const hiveGain = amountOf(hiveAfter ? Buffer.from(hiveAfter.data[0], "base64") : null) - amountOf(before[1]?.data);
    // SOL fees: the wallet's SOL change also carries the transaction fee and rent the claim pays (found on devnet: the
    // first $HIVE distribution cost the payer Pump's minimumRequired, 329,600 lamports), so count Pump's own figure.
    let solGain = 0n;
    if (isSol) {
      const m = await this.sdk.getMinimumDistributableFee(mint, this.wallet, { payer: this.wallet }).catch(() => null);
      solGain = m ? (BigInt(m.distributableFees.toString()) * BigInt(me.shareBps)) / 10_000n : solNet > 0n ? solNet : 0n;
    }
    if (solGain <= 0n && hiveGain <= 0n) return { ...base, solNet, hiveGain, skipped: "nothing owed" };
    return { ...base, solGain, hiveGain, solNet, ...budgetOf(kind, me.shareBps, solGain, hiveGain, treasuryShareBps), ixs };
  }

  claimJobs(sources: FeeSource[]): Job[] {
    return sources.filter((s) => s.ixs.length).map((s) => ({ label: `claim ${s.label}`, ixs: s.ixs, units: 400_000, burns: {} }));
  }

  /** Which coins can be bought with $HIVE right now (route exists; no mayhem or cashback leg). */
  async canBuy(mint: string): Promise<boolean> {
    try {
      await this.sdk.resolveMultiHopRoute([this.hiveMint, new PublicKey(mint)], "buy");
      return true;
    } catch {
      return false;
    }
  }

  private minOut(q: BN) {
    return q.muln(10_000 - this.slippageBps).divn(10_000);
  }
  private async burnIx(mint: PublicKey, amount: bigint) {
    const { program, decimals } = await this.mintInfo(mint);
    return createBurnCheckedInstruction(await this.ata(mint), mint, this.wallet, amount, decimals, [], program);
  }
  private async quoteOf(path: PublicKey[], amountIn: bigint): Promise<bigint> {
    if (amountIn <= 0n) return 0n;
    const hops = await this.sdk.resolveMultiHopRoute(path, "buy");
    return BigInt((await this.sdk.simulateMultiHopSwap({ user: this.wallet, hops, side: "buy", amountIn: new BN(amountIn.toString()) })).toString());
  }
  /**
   * How much less a buy of `amount` gets after `before` was bought on the same path earlier in the batch, as a ratio in
   * parts per million: (Q(before + amount) - Q(before)) / Q(amount). Every transaction of a batch is simulated against
   * the chain as it is now, so a later buy's minimum out has to allow for the earlier ones (found on devnet: the $HIVE
   * buy moved $HIVE enough that the next SOL -> $HIVE -> coin buy fell under a 1% minimum).
   */
  private async afterRatio(path: PublicKey[], before: bigint, amount: bigint): Promise<bigint> {
    if (before <= 0n || amount <= 0n) return 1_000_000n;
    try {
      const [alone, b, both] = await Promise.all([this.quoteOf(path, amount), this.quoteOf(path, before), this.quoteOf(path, before + amount)]);
      if (alone === 0n) return 0n;
      const r = ((both - b) * 1_000_000n) / alone;
      return r > 1_000_000n ? 1_000_000n : r;
    } catch {
      return 900_000n; // cannot simulate the combined size (e.g. the wallet holds less $HIVE than both buys): allow 10% more
    }
  }

  /** Exact-in swap along `path` + burn of its minimum out (scaled by `ratioPpm` for earlier buys in the batch). */
  private async swapAndBurn(label: string, path: PublicKey[], amountIn: bigint, ratioPpm = 1_000_000n): Promise<Job & { quote: bigint }> {
    const hops = await this.sdk.resolveMultiHopRoute(path, "buy");
    const inBn = new BN(amountIn.toString());
    const quote = await this.sdk.simulateMultiHopSwap({ user: this.wallet, hops, side: "buy", amountIn: inBn });
    const min = this.minOut(quote).mul(new BN(ratioPpm.toString())).divn(1_000_000);
    if (min.lten(0)) throw new Error(`${label}: the swap would return nothing`);
    const out = path[path.length - 1];
    const ixs = [...(await PUMP_SDK.multiHopSwapInstructions({ user: this.wallet, hops, side: "buy", amountIn: inBn, minAmountOut: min })), await this.burnIx(out, BigInt(min.toString()))];
    const input = path[0].equals(NATIVE_MINT) ? null : path[0].toBase58();
    return { label, ixs, units: 250_000 * hops.length + 60_000, burns: { [out.toBase58()]: BigInt(min.toString()) }, direct: input ? { [input]: amountIn } : {}, quote: BigInt(quote.toString()) };
  }

  /**
   * Every buy-and-burn job of a plan, unpacked, in landing order: the $HIVE half first, then per target its $HIVE-paid buy
   * and its SOL-paid buy. Each later buy's minimum out allows for the buys before it on the same market.
   */
  async burnJobs(plan: BurnPlan, labels: Record<string, string> = {}): Promise<Job[]> {
    const jobs: Job[] = [];
    const sol = new PublicKey(NATIVE_MINT);
    const hive = this.hiveMint;
    const hiveName = labels[hive.toBase58()] ?? "$HIVE";
    let solOnHive = 0n; // SOL already spent on $HIVE earlier in the batch
    if (plan.sol.hive > 0n) {
      jobs.push(await this.swapAndBurn(`${fmt(plan.sol.hive, 9)} SOL -> ${hiveName}, burn`, [sol, hive], plan.sol.hive));
      solOnHive += plan.sol.hive;
    }
    if (plan.hive.hive > 0n) jobs.push({ label: `burn ${fmt(plan.hive.hive, 6)} ${hiveName}`, ixs: [await this.burnIx(hive, plan.hive.hive)], units: 30_000, burns: { [hive.toBase58()]: plan.hive.hive }, direct: { [hive.toBase58()]: plan.hive.hive } });
    for (const [i, t] of plan.targets.entries()) {
      const m = new PublicKey(t);
      const name = labels[t] ?? t.slice(0, 4);
      let hiveIntoT = 0n; // $HIVE already spent on this coin earlier in the batch
      if (plan.hive.targets[i] > 0n) {
        jobs.push(await this.swapAndBurn(`${fmt(plan.hive.targets[i], 6)} ${hiveName} -> ${name}, burn`, [hive, m], plan.hive.targets[i]));
        hiveIntoT += plan.hive.targets[i];
      }
      const a = plan.sol.targets[i];
      if (a > 0n) {
        const rHive = await this.afterRatio([sol, hive], solOnHive, a);
        const viaHive = ((await this.quoteOf([sol, hive], a)) * rHive) / 1_000_000n;
        const rT = await this.afterRatio([hive, m], hiveIntoT, viaHive);
        jobs.push(await this.swapAndBurn(`${fmt(a, 9)} SOL -> ${hiveName} -> ${name}, burn`, [sol, hive, m], a, (rHive * rT) / 1_000_000n));
        solOnHive += a;
      }
    }
    return jobs.map((j) => {
      const { quote: _q, ...rest } = j as Job & { quote?: bigint };
      return rest;
    });
  }

  /**
   * After a batch landed: what each swap paid above the minimum it burned (the slippage margin), read from the landed
   * transactions' token balances, as one burn job (or null). Only amounts these transactions added are burned.
   */
  async leftoverJob(signatures: string[], jobs: Job[]): Promise<Job | null> {
    const extra = new Map<string, bigint>();
    const me = this.wallet.toBase58();
    for (const [n, sig] of signatures.entries()) {
      const tx = await this.connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx?.meta) continue;
      const amt = (l: typeof tx.meta.postTokenBalances, mint: string) => BigInt(l?.find((b) => b.owner === me && b.mint === mint)?.uiTokenAmount.amount ?? "0");
      for (const mint of Object.keys(jobs[n].burns)) {
        // Net change of the wallet's balance in this transaction = bought - burned - other outflows (the $HIVE budget
        // burned or swapped from holdings), so those are added back.
        const left = amt(tx.meta.postTokenBalances, mint) - amt(tx.meta.preTokenBalances, mint) + (jobs[n].direct?.[mint] ?? 0n);
        if (left > 0n) extra.set(mint, (extra.get(mint) ?? 0n) + left);
      }
    }
    if (!extra.size) return null;
    const ixs: TransactionInstruction[] = [];
    const burns: Record<string, bigint> = {};
    for (const [mint, v] of extra) {
      ixs.push(await this.burnIx(new PublicKey(mint), v));
      burns[mint] = v;
    }
    return { label: "burn slippage leftovers", ixs, units: 30_000 * ixs.length, burns };
  }
}

export const fmt = (v: bigint, decimals: number, frac = 4) => {
  const s = (Number(v) / 10 ** decimals).toFixed(frac);
  return s.replace(/\.?0+$/, "") || "0";
};

export interface BatchSigner {
  publicKey: PublicKey;
  signAll(txs: VersionedTransaction[]): Promise<VersionedTransaction[]>;
}

/**
 * One wallet approval: simulate every transaction (each must pass on its own, as the wallet will check), sign them all at
 * once, then send and confirm one by one. Stops at the first failure; returns the landed signatures in order.
 */
export async function sendBatch(connection: Connection, signer: BatchSigner, jobs: Job[], priority = 0, onLanded?: (job: Job, signature: string) => void): Promise<string[]> {
  if (!jobs.length) return [];
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const txs = jobs.map((j) => toTx(signer.publicKey, j, blockhash, priority));
  for (const [n, tx] of txs.entries()) {
    const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed", replaceRecentBlockhash: false });
    if (sim.value.err) throw new Error(`${jobs[n].label}: simulation failed, nothing was signed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).filter((l) => /Error|failed|insufficient|slippage/i.test(l)).slice(-3).join(" ")}`);
  }
  const signed = await signer.signAll(txs);
  const sigs: string[] = [];
  for (const [n, tx] of signed.entries()) {
    const step = { signature: base58(tx.signatures[0]), lastValidBlockHeight };
    await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    const outcome = await waitForSignature(connection, step);
    if (outcome !== "landed") throw new Error(`${jobs[n].label} ${outcome}: ${step.signature}`);
    sigs.push(step.signature);
    onLanded?.(jobs[n], step.signature);
  }
  return sigs;
}
