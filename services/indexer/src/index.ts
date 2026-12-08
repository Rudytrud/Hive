import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

/**
 * Pure decoding used by the indexer. No network, so all of it is unit-tested.
 * Layouts come from the official IDL shipped in @pump-fun/pump-sdk 4.3.1.
 */
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const CURVE_QUOTE_MINT_OFFSET = 83;
/** Tokens sold on a standard Pump curve before it completes (793.1M at 6 decimals). */
export const INITIAL_REAL_TOKEN_RESERVES = 793_100_000_000_000n;

export interface Curve {
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  realTokenReserves: bigint;
  realQuoteReserves: bigint;
  tokenTotalSupply: bigint;
  complete: boolean;
  creator: string;
  mayhem: boolean;
  /** null on curves written before custom quotes existed: those are SOL-paired. */
  quoteMint: string | null;
  depth: number | null;
}

export function decodeCurve(data: Buffer): Curve {
  if (data.length < 82) throw new Error("account is too short to be a bonding curve");
  const u64 = (o: number) => data.readBigUInt64LE(o);
  const extended = data.length > 141;
  return {
    virtualTokenReserves: u64(8),
    virtualQuoteReserves: u64(16),
    realTokenReserves: u64(24),
    realQuoteReserves: u64(32),
    tokenTotalSupply: u64(40),
    complete: data[48] === 1,
    creator: new PublicKey(data.subarray(49, 81)).toBase58(),
    mayhem: data[81] === 1,
    quoteMint: extended ? new PublicKey(data.subarray(83, 115)).toBase58() : null,
    depth: extended ? data[141] : null,
  };
}

export const isHivePaired = (c: Curve, hiveMint: string) => c.quoteMint === hiveMint && c.depth === 1 && !c.mayhem;

export function bondingProgressBps(c: Curve): number {
  if (c.complete) return 10_000;
  const sold = INITIAL_REAL_TOKEN_RESERVES - c.realTokenReserves;
  if (sold <= 0n) return 0;
  return Number((sold * 10_000n) / INITIAL_REAL_TOKEN_RESERVES);
}

/** Integer price: quote base units per 1e9 token base units. */
export const priceOf = (quote: bigint, token: bigint) => (token === 0n ? 0n : (quote * 1_000_000_000n) / token);

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}
export interface Trade {
  wallet: string;
  isBuy: boolean;
  tokenAmount: bigint;
  quoteAmount: bigint;
}

/**
 * Reads a trade out of a transaction's token balance changes instead of program logs,
 * so it keeps working across Pump instruction versions (buy, buy_v2, buy_v3, sells).
 * `venue` is the curve (or pool) account that holds the reserves.
 */
export function tradeFromBalances(pre: TokenBalance[], post: TokenBalance[], mint: string, quoteMint: string, venue: string): Trade | null {
  const delta = new Map<string, bigint>();
  const key = (b: TokenBalance) => `${b.owner ?? ""}|${b.mint}`;
  for (const b of post) delta.set(key(b), (delta.get(key(b)) ?? 0n) + BigInt(b.uiTokenAmount.amount));
  for (const b of pre) delta.set(key(b), (delta.get(key(b)) ?? 0n) - BigInt(b.uiTokenAmount.amount));

  const venueToken = delta.get(`${venue}|${mint}`) ?? 0n;
  const venueQuote = delta.get(`${venue}|${quoteMint}`) ?? 0n;
  if (venueToken === 0n || venueQuote === 0n) return null;
  if (venueToken > 0n === venueQuote > 0n) return null; // both moved the same way: not a swap

  const isBuy = venueToken < 0n;
  let wallet: string | null = null;
  let best = 0n;
  for (const [k, d] of delta) {
    const [owner, m] = k.split("|");
    if (m !== mint || owner === venue || owner === "") continue;
    const signed = isBuy ? d : -d;
    if (signed > best) {
      best = signed;
      wallet = owner;
    }
  }
  if (!wallet) return null;
  return { wallet, isBuy, tokenAmount: isBuy ? -venueToken : venueToken, quoteAmount: isBuy ? venueQuote : -venueQuote };
}

// ---- hive-vault events (Anchor: "Program data: " + base64(discriminator + borsh)) ----

const disc = (name: string) => createHash("sha256").update(`event:${name}`).digest().subarray(0, 8);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32)).toBase58();

export type VaultEvent =
  | { type: "CycleCommitted"; id: bigint; snapshotHash: string; targets: string[]; budget: bigint }
  | { type: "BuyExecuted"; cycle: bigint; leg: number; mint: string; spent: bigint; received: bigint }
  | { type: "Burned"; cycle: bigint; mint: string; amount: bigint }
  | { type: "CycleFinalized"; id: bigint; solSpent: bigint; hiveBurned: bigint }
  | { type: "CycleAbandoned"; id: bigint; hiveUnburned: bigint; childUnburned: bigint[] }
  | { type: "ConfigApplied"; version: number }
  | { type: "PauseSet"; paused: boolean; by: string };

const DEFAULT_KEY = PublicKey.default.toBase58();

export function decodeVaultEvents(logs: string[]): VaultEvent[] {
  const out: VaultEvent[] = [];
  for (const line of logs) {
    if (!line.startsWith("Program data: ")) continue;
    let b: Buffer;
    try {
      b = Buffer.from(line.slice(14), "base64");
    } catch {
      continue;
    }
    if (b.length < 8) continue;
    const d = b.subarray(0, 8);
    const p = b.subarray(8);
    try {
      if (d.equals(disc("CycleCommitted")) && p.length >= 144) {
        out.push({ type: "CycleCommitted", id: p.readBigUInt64LE(0), snapshotHash: p.subarray(8, 40).toString("hex"), targets: [0, 1, 2].map((i) => pk(p, 40 + 32 * i)).filter((k) => k !== DEFAULT_KEY), budget: p.readBigUInt64LE(136) });
      } else if (d.equals(disc("BuyExecuted")) && p.length >= 57) {
        out.push({ type: "BuyExecuted", cycle: p.readBigUInt64LE(0), leg: p[8], mint: pk(p, 9), spent: p.readBigUInt64LE(41), received: p.readBigUInt64LE(49) });
      } else if (d.equals(disc("Burned")) && p.length >= 48) {
        out.push({ type: "Burned", cycle: p.readBigUInt64LE(0), mint: pk(p, 8), amount: p.readBigUInt64LE(40) });
      } else if (d.equals(disc("CycleFinalized")) && p.length >= 24) {
        out.push({ type: "CycleFinalized", id: p.readBigUInt64LE(0), solSpent: p.readBigUInt64LE(8), hiveBurned: p.readBigUInt64LE(16) });
      } else if (d.equals(disc("CycleAbandoned")) && p.length >= 40) {
        out.push({ type: "CycleAbandoned", id: p.readBigUInt64LE(0), hiveUnburned: p.readBigUInt64LE(8), childUnburned: [0, 1, 2].map((i) => p.readBigUInt64LE(16 + 8 * i)) });
      } else if (d.equals(disc("ConfigApplied")) && p.length >= 4) {
        out.push({ type: "ConfigApplied", version: p.readUInt32LE(0) });
      } else if (d.equals(disc("PauseSet")) && p.length >= 33) {
        out.push({ type: "PauseSet", paused: p[0] === 1, by: pk(p, 1) });
      }
    } catch {
      /* a malformed line is skipped, never guessed at */
    }
  }
  return out;
}
export const eventDiscriminator = disc;
