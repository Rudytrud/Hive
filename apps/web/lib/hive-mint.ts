import { bondingCurvePda, feeSharingConfigPda, OnlinePumpSdk, PUMP_PROGRAM_ID, PUMP_SDK } from "@pump-fun/pump-sdk";
import { ExtensionType, getExtensionTypes, getMint, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";

/**
 * Read-only checks on $HIVE, which Pip launches OUTSIDE Hive (Proxima on Pump.fun, SOL-paired, from his own wallet),
 * plus the instructions that point its creator fees at the Hive fee wallet. Nothing in this file signs or sends.
 */
export class HiveMintError extends Error {}

export interface HiveMintInfo {
  mint: string;
  /** "curve": still on the bonding curve. "graduated": the curve is complete (PumpSwap pool). */
  stage: "curve" | "graduated";
  /** The curve's recorded creator: Pip's wallet, or the fee-sharing config PDA once sharing is set up. */
  curveCreator: string;
  tokenProgram: string;
}

/** Unsafe-mint rules (same as the undeployed vault program's validate_mint()): none of these may be on $HIVE. */
const UNSAFE: ExtensionType[] = [ExtensionType.PermanentDelegate, ExtensionType.TransferHook, ExtensionType.TransferFeeConfig, ExtensionType.NonTransferable, ExtensionType.DefaultAccountState];

/**
 * Is `hiveMint` a live Pump.fun coin on this cluster that can be the quote token of paired coins? Throws HiveMintError with
 * the reason, otherwise returns what it found. Mayhem Mode and Trader Cashback are refused on purpose (see runbook 4b).
 */
export async function checkHiveMint(connection: Connection, hiveMint: PublicKey): Promise<HiveMintInfo> {
  const curveInfo = await connection.getAccountInfo(bondingCurvePda(hiveMint), "confirmed");
  if (!curveInfo || !curveInfo.owner.equals(PUMP_PROGRAM_ID)) {
    throw new HiveMintError(`${hiveMint.toBase58()} has no Pump.fun bonding curve on this cluster. Is it the right mint, and the right network?`);
  }
  const curve = PUMP_SDK.decodeBondingCurve(curveInfo);
  if (!curve.quoteMint.equals(PublicKey.default)) throw new HiveMintError("$HIVE must be quoted in SOL (a normal Pump.fun coin). This coin is quoted in another token.");
  if (curve.isMayhemMode) throw new HiveMintError("$HIVE is in Mayhem Mode. Pump rejects Mayhem coins as a quote token, so BEE and HONEY could not be launched. Relaunch $HIVE with Mayhem Mode off.");
  if (curve.isCashbackCoin) throw new HiveMintError("$HIVE has Trader Cashback on. A cashback coin cannot be bought through Pump's multi-hop swap after it graduates, so buybacks of $HIVE would stop. Relaunch $HIVE with Trader Cashback off.");

  const mintInfo = await connection.getAccountInfo(hiveMint, "confirmed");
  if (!mintInfo || (!mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID) && !mintInfo.owner.equals(TOKEN_PROGRAM_ID))) throw new HiveMintError("$HIVE's mint account is not an SPL token mint.");
  const mint = await getMint(connection, hiveMint, "confirmed", mintInfo.owner);
  if (mint.freezeAuthority) throw new HiveMintError("$HIVE has a freeze authority; a frozen fee-wallet account could never burn.");
  const bad = getExtensionTypes(mint.tlvData).filter((e) => UNSAFE.includes(e));
  if (bad.length) throw new HiveMintError(`$HIVE has token extensions Hive refuses (${bad.map((e) => ExtensionType[e]).join(", ")}).`);

  // The SDK's own gate: depth, mayhem, and (for a graduated coin) that its canonical PumpSwap pool exists and is readable.
  const sdk = new OnlinePumpSdk(connection);
  try {
    await sdk.fetchPumpQuote(hiveMint, { global: await sdk.fetchGlobal() });
  } catch (e) {
    throw new HiveMintError(`Pump would not accept $HIVE as a quote token: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { mint: hiveMint.toBase58(), stage: curve.complete ? "graduated" : "curve", curveCreator: curve.creator.toBase58(), tokenProgram: mintInfo.owner.toBase58() };
}

export interface HiveFeeStatus {
  /** match: 100% to the fee wallet (`vault` field) and the curve pays through the sharing config. absent: no sharing config yet. mismatch: exists but wrong. */
  state: "match" | "absent" | "mismatch";
  vault: string;
  curveCreator: string;
  /** The sharing config's admin: the only wallet that can change the shares. null when there is no config. */
  admin: string | null;
  adminRevoked: boolean;
  shareholders: { address: string; shareBps: number }[];
  /** Whether the expected creator wallet (config) is the one that controls $HIVE's fee sharing. null = no expectation given. */
  adminIsExpectedCreator: boolean | null;
  detail: string;
}

/** Read-only: does $HIVE's Pump fee sharing already send 100% to the fee wallet (`vault` argument), and who controls it? */
export async function hiveFeeStatus(connection: Connection, hiveMint: PublicKey, vault: PublicKey, expectedCreator?: PublicKey): Promise<HiveFeeStatus> {
  const [curveInfo, cfgInfo] = await connection.getMultipleAccountsInfo([bondingCurvePda(hiveMint), feeSharingConfigPda(hiveMint)], "confirmed");
  if (!curveInfo || !curveInfo.owner.equals(PUMP_PROGRAM_ID)) throw new HiveMintError("No Pump.fun bonding curve for this mint on this cluster.");
  const curve = PUMP_SDK.decodeBondingCurve(curveInfo);
  const base = { vault: vault.toBase58(), curveCreator: curve.creator.toBase58() };
  if (!cfgInfo) {
    const who = expectedCreator ? ` Expected creator ${expectedCreator.toBase58()}${curve.creator.equals(expectedCreator) ? " is the curve's creator, as it should be" : `, but the curve's creator is ${base.curveCreator}`}.` : "";
    return { ...base, state: "absent", admin: null, adminRevoked: false, shareholders: [], adminIsExpectedCreator: null, detail: `No fee-sharing config: $HIVE's creator fees still go to ${base.curveCreator}, not to the fee wallet.${who}` };
  }
  const cfg = PUMP_SDK.decodeSharingConfig(cfgInfo);
  const shareholders = cfg.shareholders.map((s) => ({ address: s.address.toBase58(), shareBps: s.shareBps }));
  const exact = shareholders.length === 1 && shareholders[0].address === vault.toBase58() && shareholders[0].shareBps === 10_000;
  const live = curve.creator.equals(feeSharingConfigPda(hiveMint)); // fees only flow through the config once the curve's creator is the config PDA
  const admin = cfg.admin.toBase58();
  const adminIsExpectedCreator = expectedCreator ? cfg.admin.equals(expectedCreator) : null;
  const state = exact && live ? "match" : "mismatch";
  const detail = exact && live
    ? `OK: 100% of $HIVE's creator fees go to the fee wallet ${vault.toBase58()}. Sharing admin: ${admin}${adminIsExpectedCreator === true ? " (the expected creator wallet)" : adminIsExpectedCreator === false ? " (NOT the expected creator wallet!)" : ""}${cfg.adminRevoked ? " (admin revoked: the split is permanent)" : ""}.`
    : !exact
      ? `Fee sharing exists but is [${shareholders.map((s) => `${s.address}:${s.shareBps}`).join(", ")}], not 100% to the fee wallet ${vault.toBase58()}.`
      : "Fee sharing lists the fee wallet, but the curve's creator is not the sharing config, so fees do not flow through it yet.";
  return { ...base, state, admin, adminRevoked: cfg.adminRevoked, shareholders, adminIsExpectedCreator, detail };
}

/**
 * The instructions the $HIVE creator signs to route 100% of $HIVE's creator fees to the fee wallet (`vault`). Pre-graduation only
 * (a graduated coin needs the PumpSwap pool variant: use pump.fun's own fee-sharing page). Refuses unless `creator` really
 * is $HIVE's creator (or its sharing admin). Builds only: nothing is signed or sent here.
 */
export async function buildHiveFeeShareInstructions(connection: Connection, hiveMint: PublicKey, creator: PublicKey, vault: PublicKey): Promise<TransactionInstruction[]> {
  const info = await checkHiveMint(connection, hiveMint);
  if (info.stage === "graduated") throw new HiveMintError("$HIVE has graduated. This helper only builds the pre-graduation fee-share transaction; set the fee wallet as 100% shareholder on pump.fun instead.");
  const status = await hiveFeeStatus(connection, hiveMint, vault);
  if (status.state === "match") return [];
  const config = feeSharingConfigPda(hiveMint);
  if (status.state === "absent") {
    if (info.curveCreator !== creator.toBase58()) throw new HiveMintError(`${creator.toBase58()} is not $HIVE's creator (${info.curveCreator}). Only the creator can set up fee sharing.`);
    return [
      await PUMP_SDK.sweepCreatorFeeInstruction({ payer: creator, mint: hiveMint, creator, quoteMint: PublicKey.default }),
      await PUMP_SDK.createFeeSharingConfig({ creator, mint: hiveMint, pool: null }),
      await PUMP_SDK.updateFeeShares({ authority: creator, mint: hiveMint, currentShareholders: [creator], newShareholders: [{ address: vault, shareBps: 10_000 }] }),
    ];
  }
  // A config exists with other shareholders: only its admin can change it.
  if (status.admin !== creator.toBase58() || status.adminRevoked) throw new HiveMintError(`$HIVE's fee sharing is controlled by ${status.admin}${status.adminRevoked ? " (revoked, cannot be changed)" : ""}, not ${creator.toBase58()}.`);
  return [
    await PUMP_SDK.sweepCreatorFeeInstruction({ payer: creator, mint: hiveMint, creator: config, quoteMint: PublicKey.default }),
    await PUMP_SDK.updateFeeShares({ authority: creator, mint: hiveMint, currentShareholders: status.shareholders.map((s) => new PublicKey(s.address)), newShareholders: [{ address: vault, shareBps: 10_000 }] }),
  ];
}

