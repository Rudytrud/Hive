import { eq, inArray } from "drizzle-orm";
import { tokenMetadata, tokens, type Database } from "@hive/database";
import { canonicalize, DEFAULT_RANKING_CONFIG, rank, REASON_TEXT, type RankingConfig } from "@hive/ranking";
import { buildSnapshot } from "@hive/keeper/src/runner";

/** One row of the ranking as /admin/burn shows it. */
export interface RankedRow {
  mint: string;
  symbol: string | null;
  name: string | null;
  eligible: boolean;
  /** Why it is not eligible, in words (null when eligible). */
  why: string | null;
  realBuyers: number;
  /** Capped net $HIVE volume of real buyers, base units. */
  volume: string;
  score: string;
  rank: number | null;
  selected: boolean;
}

export interface BurnRanking {
  slot: number;
  windowStartSlot: number;
  snapshotHash: string;
  /** Top 3 by rank, as mints. */
  targets: string[];
  rows: RankedRow[];
  /** Every indexed coin quoted in $HIVE (candidates for fee claims), with its symbol when known. */
  coins: { mint: string; symbol: string | null }[];
  config: { minRealBuyers: number; minBuyerNetQuote: string; perBuyerCapQuote: string; minAgeSlots: number };
  canonicalJson: string;
}

/**
 * The top-3 rule the vault program used ("buyers-volume-v1", services/ranking), over the indexer's last ~24 h of trades:
 * a real buyer is a wallet other than the coin's creator whose net $HIVE buys reach minBuyerNetQuote; score = real
 * buyers x sqrt(capped volume); eligible = quoted directly in $HIVE, not Mayhem, not blocklisted, old enough, enough real
 * buyers. The fee wallet's own trades (its buybacks) never count, so a burn cannot lift its own coin's rank.
 */
export async function burnRanking(db: Database, hiveMint: string, slot: number, feeWallet: string, cfg: RankingConfig = DEFAULT_RANKING_CONFIG): Promise<BurnRanking> {
  const snap = await buildSnapshot(db, hiveMint, slot, [feeWallet]);
  const result = rank(snap, cfg);
  const all = await db.select({ mint: tokens.mint }).from(tokens).where(eq(tokens.quoteMint, hiveMint));
  const mints = all.map((t) => t.mint);
  const meta = mints.length ? await db.select({ mint: tokenMetadata.mint, symbol: tokenMetadata.symbol, name: tokenMetadata.name }).from(tokenMetadata).where(inArray(tokenMetadata.mint, mints)) : [];
  const m = new Map(meta.map((x) => [x.mint, x]));
  const rows = result.ranked
    .map((r) => ({ mint: r.mint, symbol: m.get(r.mint)?.symbol ?? null, name: m.get(r.mint)?.name ?? null, eligible: r.eligible, why: r.reason ? REASON_TEXT[r.reason] : null, realBuyers: r.realBuyers, volume: r.volume, score: r.score, rank: r.rank, selected: result.targets.includes(r.mint) }))
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || b.realBuyers - a.realBuyers);
  return {
    slot,
    windowStartSlot: snap.windowStartSlot,
    snapshotHash: result.snapshotHash,
    targets: result.targets,
    rows,
    coins: mints.map((mint) => ({ mint, symbol: m.get(mint)?.symbol ?? null })),
    config: { minRealBuyers: cfg.minRealBuyers, minBuyerNetQuote: cfg.minBuyerNetQuote.toString(), perBuyerCapQuote: cfg.perBuyerCapQuote.toString(), minAgeSlots: cfg.minAgeSlots },
    canonicalJson: canonicalize(snap),
  };
}
