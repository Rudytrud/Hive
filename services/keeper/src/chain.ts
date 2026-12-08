import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK, buyQuoteInput, canonicalPumpPoolPda as ammCanonicalPool, supportsTradeV2 } from "@pump-fun/pump-sdk/swap";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type AccountMeta, type AddressLookupTableAccount, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import bs58 from "bs58";
import { confirmByPolling } from "./confirm";
import type { ChainClient, CycleView, OnSigned, TxStatus, VaultView } from "./index";

/**
 * Real Solana client for the keeper.
 * Buys route through the Pump bonding curve (`buy_v2`) while a coin's curve is live and through its
 * canonical PumpSwap pool (`buy_exact_quote_in_v2`) once the curve is complete and migrated. The
 * vault program pins both routes, validates every forwarded account and enforces caps and price
 * bounds on-chain; the keeper only picks the route and the amounts.
 * A coin whose curve is complete but has no canonical pool yet throws PumpSwapNotImplemented
 * (kept name for compatibility), which the keeper treats as "cannot buy" (earmark burned instead).
 */
export class PumpSwapNotImplemented extends Error {}
/** Byte offsets of the vault's Config account (see programs/hive-vault tests: keeper_byte_offsets_match_the_account_layout). */
export const CONFIG_OFFSETS = { paused: 168, pumpswapEnabled: 277, maxImpactBps: 571, sampleSpacing: 538, minSamples: 546, sampleWindow: 547, cycleCount: 577, openCycle: 585, lastCycleTs: 586 } as const;
/** Cycle.finalized / Cycle.outcome (0 open, 1 settled, 2 abandoned). */
export const CYCLE_OFFSETS = { finalized: 297, outcome: 363 } as const;
/** PriceLog: mint @8, 8 samples of [ts i64, base u64, quote u64] from @40, head @232, count @233. */
export const PRICE_LOG = { samples: 40, stride: 24, slots: 8, head: 232, count: 233 } as const;
/** PumpSwap Pool.is_cashback_coin (8 disc + bump + index + 5 pubkeys + lp_supply + coin_creator + mayhem). */
export const POOL_CASHBACK_OFFSET = 244;

const ix8 = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const vecU8 = (d: Buffer) => Buffer.concat([Buffer.from(new Uint32Array([d.length]).buffer), d]);
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({ pubkey, isWritable, isSigner });

export class SolanaChainClient implements ChainClient {
  private conn: Connection;
  private sdk: OnlinePumpSdk;
  private amm: OnlinePumpAmmSdk;
  readonly config: PublicKey;
  readonly vaultPda: PublicKey;

  private lookupTables: AddressLookupTableAccount[] | null = null;

  /**
   * lookupTable: optional address lookup table holding the static accounts (Pump program, global, fee config, ...).
   * Buy transactions forward ~25-30 Pump accounts; without a table they can exceed the 1232-byte limit.
   */
  constructor(rpcUrl: string, private program: PublicKey, private hiveMint: PublicKey, private keeper: Keypair, private slippagePct: number, private lookupTable?: PublicKey) {
    this.conn = new Connection(rpcUrl, "confirmed");
    this.sdk = new OnlinePumpSdk(this.conn);
    this.amm = new OnlinePumpAmmSdk(this.conn);
    this.config = PublicKey.findProgramAddressSync([Buffer.from("config")], program)[0];
    this.vaultPda = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], program)[0];
  }
  static loadKeypair(path: string): Keypair {
    return SolanaChainClient.keypairFromJson(readFileSync(path, "utf8"));
  }
  static keypairFromJson(json: string): Keypair {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(json) as number[]));
  }
  private cyclePda(id: number) {
    return PublicKey.findProgramAddressSync([Buffer.from("cycle"), u64(BigInt(id))], this.program)[0];
  }
  get hiveMintKey() {
    return this.hiveMint;
  }
  private async hiveAta() {
    const tokenProgram = (await this.conn.getAccountInfo(this.hiveMint))!.owner;
    return { tokenProgram, ata: getAssociatedTokenAddressSync(this.hiveMint, this.vaultPda, true, tokenProgram) };
  }

  now() {
    return Math.floor(Date.now() / 1000);
  }
  currentSlot() {
    return this.conn.getSlot("confirmed");
  }

  async vault(): Promise<VaultView> {
    const [cfg, lamports, rent] = await Promise.all([this.conn.getAccountInfo(this.config), this.conn.getBalance(this.vaultPda), this.conn.getMinimumBalanceForRentExemption(0)]);
    if (!cfg) throw new Error("hive-vault config account not found: is the program initialized?");
    const d = cfg.data;
    const cycleCount = Number(d.readBigUInt64LE(CONFIG_OFFSETS.cycleCount));
    const open = d[CONFIG_OFFSETS.openCycle] === 1;
    const { ata } = await this.hiveAta();
    const hive = await this.conn.getTokenAccountBalance(ata).catch(() => null);
    return {
      paused: d[CONFIG_OFFSETS.paused] === 1,
      openCycleId: open ? cycleCount - 1 : null,
      nextCycleId: cycleCount,
      lastCycleTs: Number(d.readBigInt64LE(CONFIG_OFFSETS.lastCycleTs)),
      availableLamports: BigInt(Math.max(0, lamports - rent)),
      hiveBalance: BigInt(hive?.value.amount ?? "0"),
    };
  }

  async cycle(id: number): Promise<CycleView | null> {
    const info = await this.conn.getAccountInfo(this.cyclePda(id));
    if (!info) return null;
    const d = info.data;
    const count = d[144];
    const three = (o: number) => [0, 1, 2].map((i) => d.readBigUInt64LE(o + 8 * i));
    return {
      id,
      targets: Array.from({ length: count }, (_, i) => new PublicKey(d.subarray(48 + 32 * i, 80 + 32 * i)).toBase58()),
      mainSolBudget: d.readBigUInt64LE(153),
      slotSolBudget: d.readBigUInt64LE(161),
      solSpentMain: d.readBigUInt64LE(169),
      solSpentTarget: three(177),
      hiveToBurn: d.readBigUInt64LE(201),
      hiveForTarget: three(209),
      childBought: three(241),
      childBurned: three(265),
      finalized: d[CYCLE_OFFSETS.finalized] === 1,
      outcome: d.length > CYCLE_OFFSETS.outcome ? (["open", "settled", "abandoned"] as const)[d[CYCLE_OFFSETS.outcome]] ?? "open" : d[CYCLE_OFFSETS.finalized] === 1 ? "settled" : "open",
    };
  }

  async status(signature: string): Promise<TxStatus> {
    const { value } = await this.conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const s = value[0];
    if (!s) {
      // Unknown to the cluster. Only call it failed once its blockhash can no longer land.
      return "unknown";
    }
    if (s.err) return "failed";
    return s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized" ? "confirmed" : "unknown";
  }

  private async tables(): Promise<AddressLookupTableAccount[]> {
    if (this.lookupTables) return this.lookupTables;
    if (!this.lookupTable) return (this.lookupTables = []);
    const t = (await this.conn.getAddressLookupTable(this.lookupTable)).value;
    if (!t) throw new Error(`address lookup table ${this.lookupTable.toBase58()} not found`);
    return (this.lookupTables = [t]);
  }

  /**
   * Creates the vault's token account in its own transaction when missing, so buy transactions stay small.
   * Idempotent, so its signature is deliberately not recorded as the step's signature: recovery must
   * only ever resolve the buy itself.
   */
  private async ensureAta(ata: PublicKey, mint: PublicKey, tokenProgram: PublicKey): Promise<void> {
    if (await this.conn.getAccountInfo(ata)) return;
    await this.send([createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, this.vaultPda, mint, tokenProgram)], async () => {}, 60_000);
  }

  /**
   * A Pump buy quoted in a pump coin creates missing fee/creator token accounts inside the CPI and bills
   * the buyer (the vault) ~2 mSOL each. buy_target only allows a tiny SOL allowance, so the first buy of a
   * new paired coin reverted with OverBudget (seen on devnet). The keeper pre-creates those accounts and
   * pays their rent itself, so the vault's SOL is never used for it.
   */
  private async prefundBuyAccounts(buy: TransactionInstruction, mints: PublicKey[]): Promise<void> {
    const keys = buy.keys.map((k) => k.pubkey);
    const infos = await this.conn.getMultipleAccountsInfo(keys);
    // A canonical ATA address can hold lamports without being a token account yet (system-owned, no data):
    // the program only credits rent for accounts that were empty before the CPI, so create those too.
    const uninitialized = (i: number) => !infos[i] || (infos[i]!.owner.equals(SystemProgram.programId) && infos[i]!.data.length === 0);
    const missing = new Set(keys.filter((k, i) => uninitialized(i) && buy.keys[i].isWritable).map((k) => k.toBase58()));
    if (missing.size === 0) return;
    const programs = await Promise.all(mints.map(async (m) => (await this.conn.getAccountInfo(m))!.owner));
    const create: TransactionInstruction[] = [];
    for (const owner of keys) {
      for (let j = 0; j < mints.length; j++) {
        const ata = getAssociatedTokenAddressSync(mints[j], owner, true, programs[j]);
        if (missing.has(ata.toBase58())) {
          missing.delete(ata.toBase58());
          create.push(createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, owner, mints[j], programs[j]));
        }
      }
    }
    for (let i = 0; i < create.length; i += 4) await this.send(create.slice(i, i + 4), async () => {}, 200_000);
  }

  private async send(instructions: TransactionInstruction[], onSigned: OnSigned, units = 400_000): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({ payerKey: this.keeper.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...instructions] }).compileToV0Message(await this.tables());
    const tx = new VersionedTransaction(message);
    let size = Infinity;
    try {
      size = tx.serialize().length;
    } catch {
      // web3.js throws when the message does not fit its buffer
    }
    if (size > 1232) throw new Error(`transaction is ${size} bytes (limit 1232); set KEEPER_LOOKUP_TABLE to an address lookup table with the static accounts`);
    tx.sign([this.keeper]);
    const signature = bs58.encode(tx.signatures[0]);
    // Simulate before recording the signature: a transaction that fails simulation is never broadcast,
    // and recording it first left the step waiting forever on a signature the cluster never saw.
    const sim = await this.conn.simulateTransaction(tx, { commitment: "confirmed" });
    if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-25).join(" | ")}`);
    await onSigned(signature); // persisted before broadcast
    const raw = tx.serialize();
    await this.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 5 });
    const res = await confirmByPolling(this.conn, signature, lastValidBlockHeight, raw);
    if (res.err) throw new Error(`transaction failed: ${JSON.stringify(res.err)}`);
    return signature;
  }

  async canBuyHive(): Promise<boolean> {
    const m = await this.market(this.hiveMint, NATIVE_MINT);
    if (!m) return false;
    if (!m.complete) return true;
    if (m.cashback) return false;
    const cfg = await this.conn.getAccountInfo(this.config);
    return !!m.pool && !!cfg && cfg.data[CONFIG_OFFSETS.pumpswapEnabled] === 1;
  }

  async canBuyTarget(mint: string): Promise<boolean> {
    try {
      await this.marketKeys(new PublicKey(mint), this.hiveMint);
    } catch {
      return false;
    }
    const m = await this.market(new PublicKey(mint), this.hiveMint);
    if (!m?.complete) return true;
    if (m.cashback) return false;
    const cfg = await this.conn.getAccountInfo(this.config);
    return !!cfg && cfg.data[CONFIG_OFFSETS.pumpswapEnabled] === 1;
  }

  private curvePda(mint: PublicKey) {
    return PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), mint.toBuffer()], PUMP_PROGRAM_ID)[0];
  }

  /**
   * Where a coin trades: its curve while live; once complete, its canonical PumpSwap pool
   * (index 0, created by Pump's migrate, quote = the curve's quote mint).
   */
  private async market(mint: PublicKey, quote: PublicKey): Promise<{ curve: PublicKey; complete: boolean; pool?: PublicKey; poolBase?: PublicKey; poolQuote?: PublicKey; cashback?: boolean } | null> {
    const curve = this.curvePda(mint);
    const info = await this.conn.getAccountInfo(curve);
    if (!info) return null;
    // BondingCurve.complete is the byte after five u64 reserves/supply fields (offset 8 + 40 = 48).
    const complete = info.data[48] === 1;
    if (!complete) return { curve, complete };
    const pool = ammCanonicalPool(mint, quote);
    const p = await this.conn.getAccountInfo(pool);
    if (!p || !p.owner.equals(PUMP_AMM_PROGRAM_ID)) return { curve, complete };
    // Pool.is_cashback_coin @244: such pools only trade through v1, which the vault does not route.
    return { curve, complete, pool, poolBase: new PublicKey(p.data.subarray(139, 171)), poolQuote: new PublicKey(p.data.subarray(171, 203)), cashback: p.data[POOL_CASHBACK_OFFSET] === 1 };
  }

  /** commit_targets remaining accounts for one coin: [mint, curve] (+ [pool, pool_base, pool_quote] when complete). */
  private async marketKeys(mint: PublicKey, quote: PublicKey): Promise<AccountMeta[]> {
    const m = await this.market(mint, quote);
    if (!m) throw new Error(`${mint.toBase58()} has no Pump curve`);
    const keys = [meta(mint), meta(m.curve)];
    if (m.complete) {
      if (!m.pool) throw new PumpSwapNotImplemented(`${mint.toBase58()} curve is complete but its PumpSwap pool does not exist yet`);
      keys.push(meta(m.pool), meta(m.poolBase!), meta(m.poolQuote!));
    }
    return keys;
  }

  /**
   * The effective quote reserve the program measures price impact against (read_market): the curve's
   * virtual quote reserves, or after graduation the pool's quote balance plus its signed virtual offset.
   */
  async effectiveQuoteReserve(mint: PublicKey, quote: PublicKey): Promise<bigint | null> {
    const m = await this.market(mint, quote);
    if (!m) return null;
    if (!m.complete) {
      const d = (await this.conn.getAccountInfo(m.curve))!.data;
      return d.readBigUInt64LE(16);
    }
    if (!m.pool || !m.poolQuote) return null;
    const [p, bal] = await Promise.all([this.conn.getAccountInfo(m.pool), this.conn.getTokenAccountBalance(m.poolQuote)]);
    if (!p) return null;
    const lo = p.data.readBigUInt64LE(245);
    const hi = p.data.readBigInt64LE(253);
    const virt = (hi << 64n) + lo;
    const eff = BigInt(bal.value.amount) + virt;
    return eff > 0n ? eff : 0n;
  }

  /**
   * Largest spend that stays inside max_impact_bps of the effective quote reserve, with 2% headroom for the
   * reserve moving and for native costs the program counts in `spent`. Returns `want` when it already fits.
   */
  async clampToImpact(mint: PublicKey, quote: PublicKey, want: bigint): Promise<bigint> {
    const cfg = await this.conn.getAccountInfo(this.config);
    const reserve = await this.effectiveQuoteReserve(mint, quote);
    if (!cfg || reserve === null) return want;
    const bps = BigInt(cfg.data.readUInt16LE(CONFIG_OFFSETS.maxImpactBps));
    const cap = (reserve * bps * 98n) / (10_000n * 100n);
    return want < cap ? want : cap;
  }

  priceLogPda(mint: PublicKey) {
    return PublicKey.findProgramAddressSync([Buffer.from("price"), mint.toBuffer()], this.program)[0];
  }

  private async priceParams() {
    const cfg = await this.conn.getAccountInfo(this.config);
    if (!cfg) throw new Error("hive-vault config account not found");
    const d = cfg.data;
    return { spacing: Number(d.readBigInt64LE(CONFIG_OFFSETS.sampleSpacing)), minSamples: d[CONFIG_OFFSETS.minSamples], window: Number(d.readBigInt64LE(CONFIG_OFFSETS.sampleWindow)) };
  }

  /** Timestamps of the samples in a mint's PriceLog (empty when it does not exist yet). */
  private async sampleTimes(mint: PublicKey): Promise<number[]> {
    const info = await this.conn.getAccountInfo(this.priceLogPda(mint));
    if (!info || !info.owner.equals(this.program)) return [];
    const count = Math.min(info.data[PRICE_LOG.count], PRICE_LOG.slots);
    return Array.from({ length: count }, (_, i) => Number(info.data.readBigInt64LE(PRICE_LOG.samples + PRICE_LOG.stride * i)));
  }

  /**
   * Records one reserve sample per mint into its PriceLog (record_price), skipping mints sampled less than
   * sample_spacing ago or whose market cannot be read. commit_targets checks the live price against the median
   * of these samples, so a price pushed just before a cycle cannot set the cycle's reference. The keeper pays the
   * PriceLog rent (once per mint) and the fees.
   */
  async recordPrices(mints: string[]): Promise<string[]> {
    const { spacing } = await this.priceParams();
    const recorded: string[] = [];
    for (const m of [...new Set(mints)]) {
      const mint = new PublicKey(m);
      const times = await this.sampleTimes(mint);
      if (times.length > 0 && this.now() - Math.max(...times) < spacing) continue;
      let market: AccountMeta[];
      try {
        market = await this.marketKeys(mint, mint.equals(this.hiveMint) ? NATIVE_MINT : this.hiveMint);
      } catch {
        continue; // no readable market (e.g. graduated, pool not created yet)
      }
      const data = Buffer.concat([ix8("record_price"), mint.toBuffer()]);
      const keys = [meta(this.keeper.publicKey, true, true), meta(this.config), meta(this.hiveMint), meta(this.priceLogPda(mint), true), meta(SystemProgram.programId), ...market];
      await this.send([{ programId: this.program, keys, data }], async () => {}, 100_000);
      recorded.push(m);
    }
    return recorded;
  }

  /** Mints that have fewer fresh samples than commit_targets requires. */
  async missingSamples(mints: string[]): Promise<string[]> {
    const { minSamples, window } = await this.priceParams();
    if (minSamples === 0) return [];
    const now = this.now();
    const out: string[] = [];
    for (const m of mints) {
      const fresh = (await this.sampleTimes(new PublicKey(m))).filter((t) => now - t >= 1 && now - t <= window).length; // same-second samples do not count on-chain
      if (fresh < minSamples) out.push(m);
    }
    return out;
  }

  private wsolAta() {
    return getAssociatedTokenAddressSync(NATIVE_MINT, this.vaultPda, true, TOKEN_PROGRAM_ID);
  }

  async collectFees(onSigned: OnSigned): Promise<string | null> {
    let res: unknown;
    try {
      res = await this.sdk.buildDistributeCreatorFeesInstructions(this.hiveMint, { payer: this.keeper.publicKey });
    } catch (err) {
      // No fee-sharing config on $HIVE yet: nothing to sweep. The cycle still runs on what the vault holds
      // (e.g. the 20% fee share from paired coins) instead of failing every pass.
      if (err instanceof Error && /sharing config not found/i.test(err.message)) return null;
      throw err;
    }
    const ixs = (res as unknown as { instructions: TransactionInstruction[] }).instructions;
    if (!ixs || ixs.length === 0) return null;
    return this.send(ixs, onSigned);
  }

  async commitTargets(snapshotHash: string, targets: string[], onSigned: OnSigned): Promise<string> {
    const v = await this.vault();
    const { ata, tokenProgram } = await this.hiveAta();
    const mints = targets.map((t) => new PublicKey(t));
    const data = Buffer.concat([ix8("commit_targets"), Buffer.from(snapshotHash, "hex"), Buffer.from(new Uint32Array([mints.length]).buffer), ...mints.map((m) => m.toBuffer())]);
    const keys = [
      meta(this.keeper.publicKey, true, true),
      meta(this.config, true),
      meta(this.vaultPda),
      meta(ata),
      meta(this.cyclePda(v.nextCycleId), true),
      meta(SystemProgram.programId),
      // Each market is followed by its PriceLog PDA (the keeper-recorded reference samples).
      ...(await this.marketKeys(this.hiveMint, NATIVE_MINT)),
      meta(this.priceLogPda(this.hiveMint)),
      ...(await Promise.all(mints.map(async (m) => [...(await this.marketKeys(m, this.hiveMint)), meta(this.priceLogPda(m))]))).flat(),
    ];
    // The vault's $HIVE account must exist before the first commit; the keeper pays its rent.
    const ensure = createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, this.vaultPda, this.hiveMint, tokenProgram);
    return this.send([ensure, { programId: this.program, keys, data }], onSigned);
  }

  /**
   * Builds the venue buy with the vault as the buyer: Pump `buy_v2` while the curve is live, the
   * canonical PumpSwap pool's `buy_exact_quote_in_v2` once migrated. Returns only the venue
   * instruction; the vault program wraps SOL itself for PumpSwap $HIVE buys.
   */
  private async venueBuy(mint: PublicKey, quote: PublicKey, quoteAmount: bigint): Promise<{ buy: TransactionInstruction; minOut: bigint; ata: PublicKey; tokenProgram: PublicKey; curve: PublicKey }> {
    const tokenProgram = (await this.conn.getAccountInfo(mint))!.owner;
    const ata = getAssociatedTokenAddressSync(mint, this.vaultPda, true, tokenProgram);
    const m = await this.market(mint, quote);
    if (!m) throw new Error(`${mint.toBase58()} has no Pump curve`);
    const spend = new BN(quoteAmount.toString());
    if (m.complete) {
      if (!m.pool) throw new PumpSwapNotImplemented(`${mint.toBase58()} curve is complete but its PumpSwap pool does not exist yet`);
      const cfg = await this.conn.getAccountInfo(this.config);
      if (!cfg || cfg.data[CONFIG_OFFSETS.pumpswapEnabled] !== 1) throw new PumpSwapNotImplemented("PumpSwap route is disabled in the vault params");
      const quoteProgram = (await this.conn.getAccountInfo(quote))!.owner;
      const state = await this.amm.swapSolanaState(m.pool, this.vaultPda, ata, getAssociatedTokenAddressSync(quote, this.vaultPda, true, quoteProgram));
      if (!supportsTradeV2(state.pool)) throw new PumpSwapNotImplemented(`${mint.toBase58()} is a cashback pool; it only trades through PumpSwap v1, which the vault does not route`);
      const { base } = buyQuoteInput({
        quote: spend, slippage: this.slippagePct, baseReserve: state.poolBaseAmount, quoteReserve: state.poolQuoteAmount,
        virtualQuoteReserves: state.pool.virtualQuoteReserves, globalConfig: state.globalConfig, baseMintAccount: state.baseMintAccount,
        baseMint: state.baseMint, coinCreator: state.pool.coinCreator, creator: state.pool.creator, feeConfig: state.feeConfig,
        quoteMint: state.pool.quoteMint, isMayhemMode: state.pool.isMayhemMode, creatorFeeBps: state.pool.creatorFeeBps,
        quoteTransferFee: state.quoteTransferFee, tradeV2: true,
      });
      const out = BigInt(base.toString());
      const minOut = (out * BigInt(100 - this.slippagePct)) / 100n;
      const ixs = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state, spend, new BN(minOut.toString()));
      const buy = ixs.filter((i) => i.programId.equals(PUMP_AMM_PROGRAM_ID)).at(-1);
      if (!buy) throw new Error("SDK returned no PumpSwap buy instruction");
      await this.useExistingBuybackAta(buy, state.globalConfig.buybackFeeRecipients, quote, quoteProgram);
      return { buy, minOut, ata, tokenProgram, curve: m.curve };
    }
    const state = await this.sdk.fetchBuyState(mint, this.vaultPda, tokenProgram);
    const [global, feeConfig] = await Promise.all([this.sdk.fetchGlobal(), this.sdk.fetchFeeConfig()]);
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: state.bondingCurve.tokenTotalSupply, bondingCurve: state.bondingCurve, amount: spend, quoteMint: state.quoteMint });
    const ixs = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: state.bondingCurveAccountInfo, bondingCurve: state.bondingCurve, associatedUserAccountInfo: state.associatedUserAccountInfo, mint, user: this.vaultPda, amount, quoteAmount: spend, slippage: this.slippagePct, tokenProgram, quoteTokenProgram: state.quoteTokenProgram });
    const buy = ixs.filter((i) => i.programId.equals(PUMP_PROGRAM_ID)).at(-1);
    if (!buy) throw new Error("SDK returned no Pump buy instruction");
    const out = BigInt(amount.toString());
    return { buy, minOut: (out * BigInt(100 - this.slippagePct)) / 100n, ata, tokenProgram, curve: m.curve };
  }
  /**
   * buy_exact_quote_in_v2 pays a protocol leg to a listed buyback recipient's canonical quote ATA. The SDK
   * picks a recipient at random, and for a $HIVE-quoted pool that ATA usually does not exist yet, so the buy
   * reverted. Point the buy at a recipient whose ATA exists; if none does, the keeper creates one (it pays the
   * rent, never the vault).
   */
  private async useExistingBuybackAta(buy: TransactionInstruction, recipients: PublicKey[], quote: PublicKey, quoteProgram: PublicKey): Promise<void> {
    const listed = recipients.filter((r) => !r.equals(PublicKey.default));
    const atas = listed.map((r) => getAssociatedTokenAddressSync(quote, r, true, quoteProgram));
    const slot = buy.keys.findIndex((k) => atas.some((a) => a.equals(k.pubkey)));
    if (slot < 0 || atas.length === 0) return;
    const infos = await this.conn.getMultipleAccountsInfo(atas);
    let pick = infos.findIndex((i) => !!i);
    if (pick < 0) {
      pick = 0;
      await this.send([createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, atas[0], listed[0], quote, quoteProgram)], async () => {}, 100_000);
    }
    buy.keys[slot] = { ...buy.keys[slot], pubkey: atas[pick] };
  }
  /** The vault is a PDA: it signs inside the program, so it must not be marked as a transaction signer. */
  private forwardKeys(buy: TransactionInstruction): AccountMeta[] {
    return buy.keys.map((k) => (k.pubkey.equals(this.vaultPda) ? { ...k, isSigner: false } : k));
  }
  /**
   * Every buy measures the vault's canonical wSOL account. unwrap_sol is permissionless, so anyone can
   * close it between transactions: recreate it idempotently inside the buy transaction itself.
   */
  private wsolIx(): { wsol: PublicKey; create: TransactionInstruction } {
    const wsol = this.wsolAta();
    return { wsol, create: createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, wsol, this.vaultPda, NATIVE_MINT, TOKEN_PROGRAM_ID) };
  }

  async buyHive(cycleId: number, leg: number | "main", maxLamports: bigint, onSigned: OnSigned): Promise<string | null> {
    if (maxLamports === 0n) return null;
    // Spend a little under the cap so price movement inside the slippage band still fits the on-chain budget.
    const spend = await this.clampToImpact(this.hiveMint, NATIVE_MINT, (maxLamports * 100n) / BigInt(100 + this.slippagePct));
    if (spend === 0n) throw new Error("the $HIVE market is too thin for any buy within max_impact_bps");
    const { buy, minOut, ata, tokenProgram, curve } = await this.venueBuy(this.hiveMint, NATIVE_MINT, spend);
    // PumpSwap: the program wraps exactly the exact-in quote amount; rent the venue bills (volume
    // accumulator, fee ATAs) comes from native SOL and still counts against max_sol on-chain.
    const data = Buffer.concat([ix8("buy_hive"), Buffer.from([leg === "main" ? 255 : leg]), u64(maxLamports), u64(minOut), vecU8(buy.data)]);
    await this.ensureAta(ata, this.hiveMint, tokenProgram);
    const { wsol, create } = this.wsolIx();
    const keys = [meta(this.keeper.publicKey, false, true), meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda, true), meta(ata, true), meta(wsol, true), meta(curve), meta(buy.programId), meta(SystemProgram.programId), meta(TOKEN_PROGRAM_ID), ...this.forwardKeys(buy)];
    await this.prefundBuyAccounts(buy, [this.hiveMint, NATIVE_MINT]);
    return this.send([create, { programId: this.program, keys, data }], onSigned, 600_000);
  }

  async buyTarget(cycleId: number, index: number, maxHive: bigint, onSigned: OnSigned): Promise<string | null> {
    if (maxHive === 0n) return null;
    const cy = await this.cycle(cycleId);
    if (!cy) throw new Error("cycle not found");
    const mint = new PublicKey(cy.targets[index]);
    const spend = await this.clampToImpact(mint, this.hiveMint, (maxHive * 100n) / BigInt(100 + this.slippagePct));
    if (spend === 0n) throw new Error(`${mint.toBase58()} market is too thin for any buy within max_impact_bps`);
    const { buy, minOut, ata, tokenProgram, curve } = await this.venueBuy(mint, this.hiveMint, spend);
    const hive = await this.hiveAta();
    const solAllowance = cy.slotSolBudget - cy.solSpentTarget[index] < 5_000_000n ? cy.slotSolBudget - cy.solSpentTarget[index] : 5_000_000n;
    const data = Buffer.concat([ix8("buy_target"), Buffer.from([index]), u64(maxHive), u64(solAllowance), u64(minOut), vecU8(buy.data)]);
    await this.ensureAta(ata, mint, tokenProgram);
    const { wsol, create } = this.wsolIx();
    const keys = [meta(this.keeper.publicKey, false, true), meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda, true), meta(hive.ata, true), meta(ata, true), meta(wsol, true), meta(curve), meta(buy.programId), meta(TOKEN_PROGRAM_ID), ...this.forwardKeys(buy)];
    await this.prefundBuyAccounts(buy, [mint, this.hiveMint]);
    return this.send([create, { programId: this.program, keys, data }], onSigned, 600_000);
  }

  reassignToBurn(cycleId: number, index: number, onSigned: OnSigned): Promise<string> {
    const keys = [meta(this.keeper.publicKey, false, true), meta(this.config), meta(this.cyclePda(cycleId), true)];
    return this.send([{ programId: this.program, keys, data: Buffer.concat([ix8("reassign_to_burn"), Buffer.from([index])]) }], onSigned);
  }

  async burnHive(cycleId: number, onSigned: OnSigned): Promise<string | null> {
    const { ata, tokenProgram } = await this.hiveAta();
    const keys = [meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda), meta(this.hiveMint, true), meta(ata, true), meta(tokenProgram)];
    return this.send([{ programId: this.program, keys, data: ix8("burn_hive") }], onSigned);
  }

  async burnTarget(cycleId: number, index: number, onSigned: OnSigned): Promise<string | null> {
    const cy = await this.cycle(cycleId);
    if (!cy) throw new Error("cycle not found");
    const mint = new PublicKey(cy.targets[index]);
    const tokenProgram = (await this.conn.getAccountInfo(mint))!.owner;
    const ata = getAssociatedTokenAddressSync(mint, this.vaultPda, true, tokenProgram);
    const keys = [meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda), meta(mint, true), meta(ata, true), meta(tokenProgram)];
    return this.send([{ programId: this.program, keys, data: Buffer.concat([ix8("burn_target"), Buffer.from([index])]) }], onSigned);
  }

  finalize(cycleId: number, onSigned: OnSigned): Promise<string> {
    return this.send([{ programId: this.program, keys: [meta(this.keeper.publicKey, false, true), meta(this.config, true), meta(this.cyclePda(cycleId), true)], data: ix8("finalize_cycle") }], onSigned);
  }
}
export { PUMP_AMM_PROGRAM_ID };
