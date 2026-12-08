import { creatorVaultPda, feeSharingConfigPda, getBuyTokenAmountFromSolAmount, OnlinePumpSdk, PUMP_SDK } from "@pump-fun/pump-sdk";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";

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
  feeShareTx: VersionedTransaction;
  blockhash: string;
  lastValidBlockHeight: number;
  /** $HIVE base units the wallet may spend on the first buy, slippage included. */
  maxHiveCost: bigint;
  estimatedTokensOut: bigint;
  networkFeeLamports: bigint;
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

  const mint = Keypair.generate();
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
  // DistributeCreatorFeesV2 (run inside updateFeeSharesV2) reads the curve creator vault's $HIVE account, which
  // only exists after the first trade. Create it first, or a fresh coin's fee-share update fails (InvalidAccountData).
  const creatorVault = creatorVaultPda(feeSharingConfigPda(mint.publicKey));
  const feeShareIxs = [
    await PUMP_SDK.createFeeSharingConfig({ creator, mint: mint.publicKey, pool: null }),
    createAssociatedTokenAccountIdempotentInstruction(creator, getAssociatedTokenAddressSync(hiveMint, creatorVault, true, quoteTokenProgram), creatorVault, hiveMint, quoteTokenProgram),
    await PUMP_SDK.updateFeeSharesV2({
      authority: creator,
      mint: mint.publicKey,
      currentShareholders: [creator],
      newShareholders: [
        { address: creator, shareBps: 10_000 - treasuryShareBps },
        { address: treasury, shareBps: treasuryShareBps },
      ],
      quoteMint: hiveMint,
      quoteTokenProgram,
      bondingCurveComplete: false,
    }),
  ];

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const build = (ixs: TransactionInstruction[], units: number) =>
    new VersionedTransaction(
      new TransactionMessage({ payerKey: creator, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs] }).compileToV0Message(),
    );

  let createTx: VersionedTransaction;
  let feeShareTx: VersionedTransaction;
  try {
    createTx = build(createIxs, 500_000);
    feeShareTx = build(feeShareIxs, 300_000);
    if (createTx.serialize().length > 1232 || feeShareTx.serialize().length > 1232) throw new Error("over 1232 bytes");
  } catch {
    throw new LaunchError("too_large", "This launch does not fit in one Solana transaction. It needs an address lookup table, which is not set up yet.");
  }

  const sim = await connection.simulateTransaction(createTx, { sigVerify: false, commitment: "confirmed" });
  if (sim.value.err) {
    const hint = sim.value.logs?.filter((l) => /Error|failed|insufficient/i.test(l)).slice(-2).join(" ") ?? "";
    throw new LaunchError("simulation", `The network rejected this launch in simulation, so nothing was sent. ${hint}`.trim());
  }
  const fee = await connection.getFeeForMessage(createTx.message, "confirmed");

  createTx.sign([mint]);
  return { mint, createTx, feeShareTx, blockhash, lastValidBlockHeight, maxHiveCost, estimatedTokensOut, networkFeeLamports: BigInt(fee.value ?? 5000) * 2n };
}
