import { formatUnits } from "@hive/shared";

export const TOKEN_DECIMALS = 6; // every pump coin, $HIVE included
export const SOL_DECIMALS = 9;
const TOTAL_SUPPLY_BASE = 1_000_000_000n * 10n ** BigInt(TOKEN_DECIMALS);

export const big = (v: string | null | undefined): bigint | null => (v == null || v === "" ? null : BigInt(v.split(".")[0]));

/** 1234567 base units -> "1.23M". Integer math only. */
export function compact(amount: bigint, decimals: number): string {
  const whole = amount / 10n ** BigInt(decimals);
  const tiers: Array<[bigint, string]> = [[10n ** 12n, "T"], [10n ** 9n, "B"], [10n ** 6n, "M"], [10n ** 3n, "K"]];
  for (const [size, suffix] of tiers) {
    if (whole >= size) {
      const scaled = (whole * 100n) / size;
      return `${scaled / 100n}.${(scaled % 100n).toString().padStart(2, "0")}${suffix}`;
    }
  }
  return formatUnits(amount, decimals, whole >= 100n ? 0 : 2);
}

export const sol = (lamports: bigint, max = 3) => `${formatUnits(lamports, SOL_DECIMALS, max)} SOL`;
export const hive = (base: bigint) => `${compact(base, TOKEN_DECIMALS)} HIVE`;

/** Market cap in $HIVE base units from curve reserves. */
export function marketCap(vQuote: string | null, vToken: string | null): bigint | null {
  const q = big(vQuote);
  const t = big(vToken);
  if (q === null || t === null || t === 0n) return null;
  return (q * TOTAL_SUPPLY_BASE) / t;
}

/** Change in basis points between two integer prices. */
export function changeBps(now: string | null, then: string | null): number | null {
  const a = big(now);
  const b = big(then);
  if (a === null || b === null || b === 0n) return null;
  return Number(((a - b) * 10_000n) / b);
}
export const pct = (bps: number) => `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(2)}%`;

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });
export const utc = (d: string | Date) => `${DATE.format(new Date(d))} UTC`;

/** Ledger label for an asset column: SOL, the token's symbol, $HIVE for the $HIVE mint, else "Token". */
export const assetLabel = (asset: string, symbol: string | null, hiveMint?: string) =>
  asset === "SOL" ? "SOL" : symbol ? `$${symbol}` : hiveMint && asset === hiveMint ? "$HIVE" : "Token";
