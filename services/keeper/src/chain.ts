import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import bs58 from "bs58";
import type { ChainClient, CycleView, OnSigned, TxStatus, VaultView } from "./index";

/**
 * Real Solana client for the keeper.
 * STATUS: compiles against the official SDK; NOT yet run against a cluster or the deployed program.
 * Buys are implemented for coins still on their bonding curve. A coin that has migrated to
 * PumpSwap throws PumpSwapNotImplemented, which the keeper treats as "cannot buy" (the earmarked
 * $HIVE is burned instead). The PumpSwap leg is an open item in docs/RESEARCH.md.
 */
export class PumpSwapNotImplemented extends Error {}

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
  readonly config: PublicKey;
  readonly vaultPda: PublicKey;

  constructor(rpcUrl: string, private program: PublicKey, private hiveMint: PublicKey, private keeper: Keypair, private slippagePct: number) {
    this.conn = new Connection(rpcUrl, "confirmed");
    this.sdk = new OnlinePumpSdk(this.conn);
    this.config = PublicKey.findProgramAddressSync([Buffer.from("config")], program)[0];
    this.vaultPda = PublicKey.findProgramAddressSync([Buffer.from("sol_vault")], program)[0];
  }
  static loadKeypair(path: string): Keypair {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
  }
  private cyclePda(id: number) {
    return PublicKey.findProgramAddressSync([Buffer.from("cycle"), u64(BigInt(id))], this.program)[0];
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
    const cycleCount = Number(d.readBigUInt64LE(601));
    const open = d[609] === 1;
    const { ata } = await this.hiveAta();
    const hive = await this.conn.getTokenAccountBalance(ata).catch(() => null);
    return {
      paused: d[168] === 1,
      openCycleId: open ? cycleCount - 1 : null,
      nextCycleId: cycleCount,
      lastCycleTs: Number(d.readBigInt64LE(610)),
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
      finalized: d[297] === 1,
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

  private async send(instructions: TransactionInstruction[], onSigned: OnSigned, units = 400_000): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
    const tx = new VersionedTransaction(
      new TransactionMessage({ payerKey: this.keeper.publicKey, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...instructions] }).compileToV0Message(),
    );
    tx.sign([this.keeper]);
    const signature = bs58.encode(tx.signatures[0]);
    await onSigned(signature); // persisted before broadcast
    const sim = await this.conn.simulateTransaction(tx, { commitment: "confirmed" });
    if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-3).join(" | ")}`);
    await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    const res = await this.conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`transaction failed: ${JSON.stringify(res.value.err)}`);
    return signature;
  }

  async collectFees(onSigned: OnSigned): Promise<string | null> {
    const res = await this.sdk.buildDistributeCreatorFeesInstructions(this.hiveMint, { payer: this.keeper.publicKey });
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
      ...mints.map((m) => meta(PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), m.toBuffer()], PUMP_PROGRAM_ID)[0])),
    ];
    // The vault's $HIVE account must exist before the first commit; the keeper pays its rent.
    const ensure = createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, this.vaultPda, this.hiveMint, tokenProgram);
    return this.send([ensure, { programId: this.program, keys, data }], onSigned);
  }

  /** Builds a Pump curve buy with the vault as the buyer and returns the raw buy instruction. */
  private async curveBuy(mint: PublicKey, quoteAmount: bigint): Promise<{ buy: TransactionInstruction; minOut: bigint; ata: PublicKey; tokenProgram: PublicKey }> {
    const tokenProgram = (await this.conn.getAccountInfo(mint))!.owner;
    const state = await this.sdk.fetchBuyState(mint, this.vaultPda, tokenProgram);
    if (state.bondingCurve.complete) throw new PumpSwapNotImplemented(`${mint.toBase58()} has migrated to PumpSwap`);
    const [global, feeConfig] = await Promise.all([this.sdk.fetchGlobal(), this.sdk.fetchFeeConfig()]);
    const spend = new BN(quoteAmount.toString());
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: state.bondingCurve.tokenTotalSupply, bondingCurve: state.bondingCurve, amount: spend, quoteMint: state.quoteMint });
    const ixs = await PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: state.bondingCurveAccountInfo, bondingCurve: state.bondingCurve, associatedUserAccountInfo: state.associatedUserAccountInfo, mint, user: this.vaultPda, amount, quoteAmount: spend, slippage: this.slippagePct, tokenProgram, quoteTokenProgram: state.quoteTokenProgram });
    const buy = ixs.filter((i) => i.programId.equals(PUMP_PROGRAM_ID)).at(-1);
    if (!buy) throw new Error("SDK returned no Pump buy instruction");
    const out = BigInt(amount.toString());
    return { buy, minOut: (out * BigInt(100 - this.slippagePct)) / 100n, ata: getAssociatedTokenAddressSync(mint, this.vaultPda, true, tokenProgram), tokenProgram };
  }
  /** The vault is a PDA: it signs inside the program, so it must not be marked as a transaction signer. */
  private forwardKeys(buy: TransactionInstruction): AccountMeta[] {
    return buy.keys.map((k) => (k.pubkey.equals(this.vaultPda) ? { ...k, isSigner: false } : k));
  }

  async buyHive(cycleId: number, leg: number | "main", maxLamports: bigint, onSigned: OnSigned): Promise<string | null> {
    if (maxLamports === 0n) return null;
    // Spend a little under the cap so price movement inside the slippage band still fits the on-chain budget.
    const spend = (maxLamports * 100n) / BigInt(100 + this.slippagePct);
    const { buy, minOut, ata, tokenProgram } = await this.curveBuy(this.hiveMint, spend);
    const data = Buffer.concat([ix8("buy_hive"), Buffer.from([leg === "main" ? 255 : leg]), u64(maxLamports), u64(minOut), vecU8(buy.data)]);
    const keys = [meta(this.keeper.publicKey, false, true), meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda, true), meta(ata, true), meta(this.program) /* vault_wsol: None */, meta(buy.programId), ...this.forwardKeys(buy)];
    const ensure = createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, this.vaultPda, this.hiveMint, tokenProgram);
    return this.send([ensure, { programId: this.program, keys, data }], onSigned, 600_000);
  }

  async buyTarget(cycleId: number, index: number, maxHive: bigint, onSigned: OnSigned): Promise<string | null> {
    if (maxHive === 0n) return null;
    const cy = await this.cycle(cycleId);
    if (!cy) throw new Error("cycle not found");
    const mint = new PublicKey(cy.targets[index]);
    const spend = (maxHive * 100n) / BigInt(100 + this.slippagePct);
    const { buy, minOut, ata, tokenProgram } = await this.curveBuy(mint, spend);
    const hive = await this.hiveAta();
    const solAllowance = cy.slotSolBudget - cy.solSpentTarget[index] < 5_000_000n ? cy.slotSolBudget - cy.solSpentTarget[index] : 5_000_000n;
    const data = Buffer.concat([ix8("buy_target"), Buffer.from([index]), u64(maxHive), u64(solAllowance), u64(minOut), vecU8(buy.data)]);
    const keys = [meta(this.keeper.publicKey, false, true), meta(this.config), meta(this.cyclePda(cycleId), true), meta(this.vaultPda, true), meta(hive.ata, true), meta(ata, true), meta(buy.programId), ...this.forwardKeys(buy)];
    const ensure = createAssociatedTokenAccountIdempotentInstruction(this.keeper.publicKey, ata, this.vaultPda, mint, tokenProgram);
    return this.send([ensure, { programId: this.program, keys, data }], onSigned, 600_000);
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
    return this.send([{ programId: this.program, keys: [meta(this.config, true), meta(this.cyclePda(cycleId), true)], data: ix8("finalize_cycle") }], onSigned);
  }
}
export { PUMP_AMM_PROGRAM_ID };
