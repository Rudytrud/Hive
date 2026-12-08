import "server-only";
import { PublicKey, type Connection } from "@solana/web3.js";

export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
// BondingCurve layout from the official IDL (pump-sdk 4.3.1); mirrored in programs/hive-vault.
const MAYHEM = 81;
const QUOTE = 83;
const DEPTH = 141;

export interface CurveCheck { ok: boolean; reason?: string; bondingCurve: string; creator?: string }

/** Reads the curve account and confirms the coin is really quoted in $HIVE. The chain decides, not the request. */
export async function verifyHivePairing(connection: Connection, mint: PublicKey, hiveMint: PublicKey): Promise<CurveCheck> {
  const [curve] = PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), mint.toBuffer()], PUMP_PROGRAM_ID);
  const bondingCurve = curve.toBase58();
  const info = await connection.getAccountInfo(curve, "confirmed");
  if (!info) return { ok: false, reason: "No Pump bonding curve exists for this mint.", bondingCurve };
  if (!info.owner.equals(PUMP_PROGRAM_ID)) return { ok: false, reason: "The curve account is not owned by the Pump program.", bondingCurve };
  if (info.data.length <= DEPTH) return { ok: false, reason: "This coin is paired to SOL, not $HIVE.", bondingCurve };
  if (!new PublicKey(info.data.subarray(QUOTE, QUOTE + 32)).equals(hiveMint)) return { ok: false, reason: "This coin is not quoted in $HIVE.", bondingCurve };
  if (info.data[MAYHEM] !== 0) return { ok: false, reason: "Mayhem-mode coins are not part of Hive.", bondingCurve };
  if (info.data[DEPTH] !== 1) return { ok: false, reason: "This coin is not paired directly to $HIVE.", bondingCurve };
  return { ok: true, bondingCurve, creator: new PublicKey(info.data.subarray(49, 81)).toBase58() };
}
