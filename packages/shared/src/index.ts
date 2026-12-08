/**
 * Shared protocol types and integer accounting.
 * Every on-chain amount is a bigint in base units. No floats touch money.
 */

export const BPS_DENOMINATOR = 10_000n;
export const MAX_TARGETS = 3;

export type CycleState =
  | "accumulating"
  | "awaiting_conditions"
  | "ranking"
  | "committing"
  | "buying"
  | "burning"
  | "finalizing"
  | "paused"
  | "failed";

export const CYCLE_STATE_LABEL: Record<CycleState, string> = {
  accumulating: "Accumulating fees",
  awaiting_conditions: "Awaiting execution conditions",
  ranking: "Ranking tokens",
  committing: "Committing selection",
  buying: "Executing buybacks",
  burning: "Burning purchased tokens",
  finalizing: "Finalizing cycle",
  paused: "Paused",
  failed: "Failed, awaiting retry",
};

export type ActivityKind =
  | "fee_collection"
  | "treasury_deposit"
  | "ranking_commit"
  | "buyback"
  | "burn"
  | "cycle_complete"
  | "config_change"
  | "pause";

export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  fee_collection: "Fee collection",
  treasury_deposit: "Treasury deposit",
  ranking_commit: "Ranking commitment",
  buyback: "Buyback",
  burn: "Burn",
  cycle_complete: "Cycle completed",
  config_change: "Config change",
  pause: "Pause event",
};

export interface AllocationConfig {
  /** Share of each cycle's spend that buys and burns $HIVE. Decided: 5000. */
  hiveBps: bigint;
  /** How many ranked tokens share the ecosystem half. Decided: 3. */
  maxTargets: number;
  /**
   * What happens to an ecosystem slot with no eligible token.
   * "carry" leaves it in the vault for the next cycle; "hive" spends it on $HIVE.
   * UNRESOLVED default: "carry". Not a Pearpad-verified rule.
   */
  emptySlotPolicy: "carry" | "hive";
}

export const DEFAULT_ALLOCATION: AllocationConfig = {
  hiveBps: 5_000n,
  maxTargets: MAX_TARGETS,
  emptySlotPolicy: "carry",
};

export interface Allocation {
  hive: bigint;
  /** One entry per selected target, in rank order. */
  targets: bigint[];
  /** Left in the vault this cycle. */
  carried: bigint;
}

/**
 * Split a cycle's spendable amount. Exact: hive + sum(targets) + carried === total.
 * The ecosystem half is divided into `maxTargets` equal slots; rounding dust goes to $HIVE.
 */
export function allocate(total: bigint, targetCount: number, cfg: AllocationConfig = DEFAULT_ALLOCATION): Allocation {
  if (total < 0n) throw new Error("total must be non-negative");
  if (cfg.hiveBps < 0n || cfg.hiveBps > BPS_DENOMINATOR) throw new Error("hiveBps out of range");
  if (!Number.isInteger(targetCount) || targetCount < 0 || targetCount > cfg.maxTargets) {
    throw new Error("targetCount out of range");
  }
  const hiveBase = (total * cfg.hiveBps) / BPS_DENOMINATOR;
  const ecosystem = total - hiveBase;
  const slot = cfg.maxTargets === 0 ? 0n : ecosystem / BigInt(cfg.maxTargets);
  const targets = Array.from({ length: targetCount }, () => slot);
  const emptySlots = BigInt(cfg.maxTargets - targetCount) * slot;
  const dust = ecosystem - slot * BigInt(cfg.maxTargets);
  const carried = cfg.emptySlotPolicy === "carry" ? emptySlots : 0n;
  const hive = hiveBase + dust + (cfg.emptySlotPolicy === "hive" ? emptySlots : 0n);
  return { hive, targets, carried };
}

/** Integer square root (floor) for bigint. */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("isqrt of negative");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** Format base units as a decimal string without floating point. */
export function formatUnits(amount: bigint, decimals: number, maxFraction = 4): string {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? `.${frac}` : ""}`;
}

export function shortAddress(address: string, head = 4, tail = 4): string {
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export const explorerTx = (sig: string, cluster: string) =>
  `https://solscan.io/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
export const explorerAccount = (addr: string, cluster: string) =>
  `https://solscan.io/account/${addr}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isBase58Address = (s: string | undefined | null): s is string => !!s && BASE58.test(s);
