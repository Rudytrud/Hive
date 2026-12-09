import { creatorVaultPda, feeSharingConfigPda, getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { pairedShareholders } from "./genesis-config";

/**
 * Builds a real Pump.fun create_v2 for a coin quoted in $HIVE, using the official SDK.
 * Nothing here is simulated or mocked. STATUS: compiles against @pump-fun/pump-sdk 4.3.1;
 * Run end to end on devnet by scripts/e2e-launch.ts (docs/DEVNET-RUN.md).
 */
export class LaunchError extends Error {
  constructor(public code: "no_quote" | "insufficient_sol" | "insufficient_hive" | "simulation" | "too_large" | "rpc", message: string) {
    super(message);
  }
}

export interface LaunchPlan {
  mint: Keypair;
  createTx: VersionedTransaction;
  /** Set when create + first buy do not fit in one transaction: send it right after createTx confirms. */
  buyTx?: VersionedTransaction;
  feeShareTx: VersionedTransaction;
  blockhash: string;
  lastValidBlockHeight: number;
  /** $HIVE base units the wallet may spend on the first buy, slippage included. */
  maxHiveCost: bigint;
  estimatedTokensOut: bigint;
  networkFeeLamports: bigint;
}

/**
 * Fee-sharing setup for a fresh $HIVE-quoted coin: sweep (harmless when empty, required after a dev buy, else
 * 6095 CreatorFeesNotSwept), create the sharing config, create the creator vault's $HIVE account, set the shares.
 * DistributeCreatorFeesV2 (run inside updateFeeSharesV2) reads the curve creator vault's $HIVE account, which
 * only exists after the first trade. Create it first, or a fresh coin's fee-share update fails (InvalidAccountData).
 */
export async function pairedFeeShareInstructions(a: { creator: PublicKey; mint: PublicKey; hiveMint: PublicKey; quoteTokenProgram: PublicKey; treasury: PublicKey; treasuryShareBps: number }): Promise<TransactionInstruction[]> {
  const creatorVault = creatorVaultPda(feeSharingConfigPda(a.mint));
  return [
    await PUMP_SDK.sweepCreatorFeeInstruction({ payer: a.creator, mint: a.mint, creator: a.creator, quoteMint: a.hiveMint, quoteTokenProgram: a.quoteTokenProgram }),
    await PUMP_SDK.createFeeSharingConfig({ creator: a.creator, mint: a.mint, pool: null }),
    createAssociatedTokenAccountIdempotentInstruction(a.creator, getAssociatedTokenAddressSync(a.hiveMint, creatorVault, true, a.quoteTokenProgram), creatorVault, a.hiveMint, a.quoteTokenProgram),
    await PUMP_SDK.updateFeeSharesV2({
      authority: a.creator,
      mint: a.mint,
      currentShareholders: [a.creator],
      newShareholders: pairedShareholders(a.creator, a.treasury, a.treasuryShareBps),
      quoteMint: a.hiveMint,
      quoteTokenProgram: a.quoteTokenProgram,
      bondingCurveComplete: false,
    }),
  ];
}

// Rent for the mint, curve and token accounts plus fees. An estimate shown before signing; the simulation is the real check.
export const ESTIMATED_SOL_NEEDED = 35_000_000n;

export async function planLaunch(args: {
  connection: Connection;
  creator: PublicKey;
  hiveMint: PublicKey;
  treasury: PublicKey;
  treasuryShareBps: number;
  name: string;
  symbol: string;
  uri: string;
  initialBuyHive: bigint;
  slippagePct?: number;
  /** Reuse a mint keypair (genesis retries keep the same address, so a landed create is detected, not repeated). */
  mint?: Keypair;
}): Promise<LaunchPlan> {
  const { connection, creator, hiveMint, treasury, treasuryShareBps, name, symbol, uri, initialBuyHive } = args;
  const slippage = args.slippagePct ?? 3;
  const sdk = new OnlinePumpSdk(connection);

  const [global, feeConfig, quoteControl, quoteTokenProgram] = await Promise.all([
    sdk.fetchGlobal(),
    sdk.fetchFeeConfig(),
    sdk.fetchQuoteControl(),
    sdk.fetchQuoteTokenProgram(hiveMint),
  ]);
  // Throws the SDK's typed errors (depth exceeded, mayhem quote, awaiting migration) when $HIVE cannot be a quote.
  const pumpQuote = await sdk.fetchPumpQuote(hiveMint, { global });
  if (!pumpQuote) throw new LaunchError("no_quote", "$HIVE has no Pump bonding curve on this network, so tokens cannot be paired to it yet.");

  const lamports = BigInt(await connection.getBalance(creator, "confirmed"));
  if (lamports < ESTIMATED_SOL_NEEDED) {
    throw new LaunchError("insufficient_sol", "Your wallet needs about 0.035 SOL for account rent and network fees. Add SOL and try again.");
  }

  const mint = args.mint ?? Keypair.generate();
  const common = { mint: mint.publicKey, name, symbol, uri, creator, user: creator, mayhemMode: false, quoteMint: hiveMint, quoteTokenProgram, pumpQuote: pumpQuote.accounts };
  let createIxs: TransactionInstruction[];
  let estimatedTokensOut = 0n;
  let maxHiveCost = 0n;

  if (initialBuyHive > 0n) {
    const hiveAta = getAssociatedTokenAddressSync(hiveMint, creator, false, quoteTokenProgram);
    const bal = await connection.getTokenAccountBalance(hiveAta, "confirmed").catch(() => null);
    maxHiveCost = (initialBuyHive * BigInt(100 + slippage)) / 100n;
    if (!bal || BigInt(bal.value.amount) < maxHiveCost) {
      throw new LaunchError("insufficient_hive", "Your wallet does not hold enough $HIVE for that first buy, including slippage. Lower the amount or buy more $HIVE.");
    }
    const quoteAmount = new BN(initialBuyHive.toString());
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: quoteAmount, quoteMint: hiveMint, quoteControl, pumpQuote: pumpQuote.curve });
    estimatedTokensOut = BigInt(amount.toString());
    createIxs = await PUMP_SDK.createV2AndBuyV2Instructions({ ...common, global, amount, quoteAmount, slippage });
  } else {
    createIxs = [await PUMP_SDK.createV2Instruction(common)];
  }

  // Second transaction: route a fixed share of this coin's creator fees to the Hive treasury.
  const feeShareIxs = await pairedFeeShareInstructions({ creator, mint: mint.publicKey, hiveMint, quoteTokenProgram, treasury, treasuryShareBps });

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const build = (ixs: TransactionInstruction[], units: number) =>
    new VersionedTransaction(
      new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs] }).compileToV0Message(),
    );

  const fits = (t: VersionedTransaction) => {
    try {
      return t.serialize().length <= 1232;
    } catch {
      return false; // web3.js throws while encoding an oversized message
    }
  };
  let createTx = build(createIxs, 500_000);
  let buyTx: VersionedTransaction | undefined;
  const feeShareTx = build(feeShareIxs, 300_000);
  if (!fits(createTx) && initialBuyHive > 0n) {
    // create_v2 + ATA + buy_v2 of a $HIVE-quoted coin reference ~35 accounts, over the 1232-byte limit without a
    // lookup table (found on devnet). Send the create first, then the first buy as its own transaction.
    const createIdx = createIxs.findIndex((i) => i.programId.equals(PUMP_PROGRAM_ID));
    createTx = build([createIxs[createIdx]], 300_000);
    buyTx = build(createIxs.filter((_, n) => n !== createIdx), 400_000);
  }
  if (!fits(createTx) || !fits(feeShareTx) || (buyTx && !fits(buyTx))) {
    throw new LaunchError("too_large", "This launch does not fit in one Solana transaction. It needs an address lookup table, which is not set up yet.");
  }

  const sim = await connection.simulateTransaction(createTx, { sigVerify: false, commitment: "confirmed" });
  if (sim.value.err) {
    const hint = sim.value.logs?.filter((l) => /Error|failed|insufficient/i.test(l)).slice(-2).join(" ") ?? "";
    throw new LaunchError("simulation", `The network rejected this launch in simulation, so nothing was sent. ${hint}`.trim());
  }
  const fee = await connection.getFeeForMessage(createTx.message, "confirmed");

  createTx.sign([mint]);
  return { mint, createTx, buyTx, feeShareTx, blockhash, lastValidBlockHeight, maxHiveCost, estimatedTokensOut, networkFeeLamports: BigInt(fee.value ?? 5000) * (buyTx ? 3n : 2n) };
}
