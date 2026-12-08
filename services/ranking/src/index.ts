import { createHash } from "node:crypto";
import { isqrt } from "@hive/shared";

/**
 * Hive ranking, strategy "buyers-volume-v1".
 *
 * Pearpad does not publish its formula, so this is Hive's own, approved as
 * "unique buyers + volume". It is pure and deterministic: the same snapshot and
 * config always produce the same ranking, so anyone can re-run a committed cycle.
 *
 *   realBuyer  = a wallet other than the creator whose net buys in the window
 *                (buys minus sells, in $HIVE base units) reach minBuyerNetQuote
 *   volume     = sum over real buyers of min(netBuy, perBuyerCapQuote)
 *   score      = realBuyers * isqrt(volume)
 *
 * Net buys make round-trip wash trades count for nothing, the per-buyer cap
 * stops one wallet from carrying a token, and the square root keeps buyer
 * breadth more important than raw size.
 */

export const STRATEGY_ID = "buyers-volume-v1";

export interface BuyerFlow {
  wallet: string;
  /** $HIVE base units spent buying the token inside the window. */
  bought: string;
  /** $HIVE base units received selling the token inside the window. */
  sold: string;
}

export interface SnapshotToken {
  mint: string;
  quoteMint: string;
  /** Pump quote-chain depth. A coin quoted directly in $HIVE is depth 1. */
  depth: number;
  mayhem: boolean;
  creator: string;
  createdAtSlot: number;
  /** Slot of the newest trade the indexer has for this token. */
  lastIndexedSlot: number;
  flows: BuyerFlow[];
}

export interface Snapshot {
  version: 1;
  strategy: typeof STRATEGY_ID;
  hiveMint: string;
  takenAtSlot: number;
  windowStartSlot: number;
  tokens: SnapshotToken[];
}

export interface RankingConfig {
  /** UNRESOLVED defaults below: Hive's own, pending owner approval before mainnet. */
  minRealBuyers: number;
  minBuyerNetQuote: bigint;
  perBuyerCapQuote: bigint;
  minAgeSlots: number;
  /** Indexer must have reached at least takenAtSlot - maxStaleSlots overall. */
  maxTargets: number;
  blocklist: string[];
}

export const DEFAULT_RANKING_CONFIG: RankingConfig = {
  minRealBuyers: 25,
  minBuyerNetQuote: 1_000_000n,
  perBuyerCapQuote: 50_000_000_000n,
  minAgeSlots: 9_000, // about one hour
  maxTargets: 3,
  blocklist: [],
};

export type IneligibleReason =
  | "not_hive_paired"
  | "wrong_depth"
  | "mayhem"
  | "blocklisted"
  | "too_new"
  | "too_few_real_buyers";

export const REASON_TEXT: Record<IneligibleReason, string> = {
  not_hive_paired: "Not quoted in $HIVE",
  wrong_depth: "Not paired directly to $HIVE",
  mayhem: "Mayhem-mode coin",
  blocklisted: "Blocked by governance",
  too_new: "Created too recently",
  too_few_real_buyers: "Too few real buyers",
};

export interface RankedToken {
  mint: string;
  eligible: boolean;
  reason: IneligibleReason | null;
  realBuyers: number;
  volume: string;
  score: string;
  /** 1-based among eligible tokens, null when ineligible. */
  rank: number | null;
}

export interface RankingResult {
  strategy: typeof STRATEGY_ID;
  snapshotHash: string;
  ranked: RankedToken[];
  /** Mints selected for buybacks, in rank order. */
  targets: string[];
}

function scoreToken(t: SnapshotToken, snap: Snapshot, cfg: RankingConfig): Omit<RankedToken, "rank"> {
  let realBuyers = 0;
  let volume = 0n;
  const seen = new Set<string>();
  for (const f of t.flows) {
    if (seen.has(f.wallet)) throw new Error(`duplicate wallet ${f.wallet} in flows for ${t.mint}`);
    seen.add(f.wallet);
    if (f.wallet === t.creator) continue;
    const net = BigInt(f.bought) - BigInt(f.sold);
    if (net < cfg.minBuyerNetQuote) continue;
    realBuyers += 1;
    volume += net > cfg.perBuyerCapQuote ? cfg.perBuyerCapQuote : net;
  }
  const score = BigInt(realBuyers) * isqrt(volume);

  let reason: IneligibleReason | null = null;
  if (t.quoteMint !== snap.hiveMint) reason = "not_hive_paired";
  else if (t.depth !== 1) reason = "wrong_depth";
  else if (t.mayhem) reason = "mayhem";
  else if (cfg.blocklist.includes(t.mint)) reason = "blocklisted";
  else if (snap.takenAtSlot - t.createdAtSlot < cfg.minAgeSlots) reason = "too_new";
  else if (realBuyers < cfg.minRealBuyers) reason = "too_few_real_buyers";

  return { mint: t.mint, eligible: reason === null, reason, realBuyers, volume: volume.toString(), score: score.toString() };
}

/** Canonical JSON: object keys sorted, tokens by mint, flows by wallet. */
export function canonicalize(snap: Snapshot): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  const ordered: Snapshot = {
    ...snap,
    tokens: [...snap.tokens]
      .sort((a, b) => (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0))
      .map((t) => ({ ...t, flows: [...t.flows].sort((a, b) => (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0)) })),
  };
  return JSON.stringify(sortKeys(ordered));
}

export function snapshotHash(snap: Snapshot): string {
  return createHash("sha256").update(canonicalize(snap)).digest("hex");
}

export function rank(snap: Snapshot, cfg: RankingConfig = DEFAULT_RANKING_CONFIG): RankingResult {
  if (snap.version !== 1 || snap.strategy !== STRATEGY_ID) throw new Error("unsupported snapshot");
  const createdAt = new Map(snap.tokens.map((t) => [t.mint, t.createdAtSlot]));
  if (createdAt.size !== snap.tokens.length) throw new Error("duplicate mint in snapshot");

  const scored = snap.tokens.map((t) => scoreToken(t, snap, cfg));
  const eligible = scored
    .filter((t) => t.eligible)
    .sort((a, b) => {
      const sa = BigInt(a.score);
      const sb = BigInt(b.score);
      if (sa !== sb) return sa > sb ? -1 : 1;
      // Ties: the older coin wins, then mint address, so order never depends on input order.
      const ca = createdAt.get(a.mint)!;
      const cb = createdAt.get(b.mint)!;
      if (ca !== cb) return ca - cb;
      return a.mint < b.mint ? -1 : 1;
    });
  const rankOf = new Map(eligible.map((t, i) => [t.mint, i + 1]));
  const ranked: RankedToken[] = [
    ...eligible.map((t) => ({ ...t, rank: rankOf.get(t.mint)! })),
    ...scored.filter((t) => !t.eligible).sort((a, b) => (a.mint < b.mint ? -1 : 1)).map((t) => ({ ...t, rank: null })),
  ];
  return {
    strategy: STRATEGY_ID,
    snapshotHash: snapshotHash(snap),
    ranked,
    // A zero score means no qualifying volume; never spend treasury on it.
    targets: eligible.filter((t) => BigInt(t.score) > 0n).slice(0, cfg.maxTargets).map((t) => t.mint),
  };
}

/** Strategy interface so a future formula can be added without touching callers. */
export interface RankingStrategy {
  id: string;
  rank(snap: Snapshot, cfg: RankingConfig): RankingResult;
}
export const STRATEGIES: Record<string, RankingStrategy> = { [STRATEGY_ID]: { id: STRATEGY_ID, rank } };
