import raw from "../../../config/genesis-paired-tokens.json";
import { parseGenesisConfig, type GenesisConfig } from "./genesis-config";

/** Used when NEXT_PUBLIC_HIVE_MINT is unset. Production sets that variable to this mint. */
export const HIVE_MINT_FALLBACK = "8TbMWRGzfE5wVkNtKhUyeEayU1DitLqRHKkxUmfGpump";

export function hiveMintAddress(configured: string | null | undefined): string {
  return configured || HIVE_MINT_FALLBACK;
}

export type LaunchedCoin = {
  name: string;
  symbol: string;
  mint: string;
  /** Path under apps/web/public, for example /genesis/bee.png. */
  image: string;
};

/** Paired coins that already have a mint and a repo image. Shown even when the index is empty. */
export function launchedCoins(config: GenesisConfig = parseGenesisConfig(raw)): LaunchedCoin[] {
  return config.pairedTokens.flatMap((t) => (t.mint && t.image ? [{ name: t.name, symbol: t.symbol, mint: t.mint, image: t.image }] : []));
}

/** Mints the burn page should count as fee sources, whether or not this browser ran genesis. */
export function genesisFeeCoins(config: GenesisConfig = parseGenesisConfig(raw)): { mint: string; symbol: string }[] {
  return launchedCoins(config).map(({ mint, symbol }) => ({ mint, symbol }));
}

/** Drop featured coins the index already returned, so a later indexer does not list them twice. */
export function unseenLaunched(coins: LaunchedCoin[], indexedMints: Iterable<string>): LaunchedCoin[] {
  const have = new Set(indexedMints);
  return coins.filter((c) => !have.has(c.mint));
}

export function pumpCoinUrl(mint: string): string {
  return `https://pump.fun/coin/${mint}`;
}

export function solscanTokenUrl(mint: string): string {
  return `https://solscan.io/token/${mint}`;
}
