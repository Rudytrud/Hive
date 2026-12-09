import { loadPublicEnv, readiness, type PublicEnv, type Readiness } from "@hive/config";

/**
 * Next only inlines NEXT_PUBLIC_* when each is referenced by its full name,
 * so they are listed one by one here and validated once.
 */
export const env: PublicEnv = loadPublicEnv({
  NEXT_PUBLIC_SOLANA_NETWORK: process.env.NEXT_PUBLIC_SOLANA_NETWORK,
  NEXT_PUBLIC_SOLANA_RPC_URL: process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
  NEXT_PUBLIC_HIVE_MINT: process.env.NEXT_PUBLIC_HIVE_MINT,
  NEXT_PUBLIC_HIVE_FEE_WALLET: process.env.NEXT_PUBLIC_HIVE_FEE_WALLET,
  NEXT_PUBLIC_HIVE_PROGRAM_ID: process.env.NEXT_PUBLIC_HIVE_PROGRAM_ID,
  NEXT_PUBLIC_TREASURY_PDA: process.env.NEXT_PUBLIC_TREASURY_PDA,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_X_URL: process.env.NEXT_PUBLIC_X_URL,
  NEXT_PUBLIC_GITHUB_URL: process.env.NEXT_PUBLIC_GITHUB_URL,
  NEXT_PUBLIC_DOCS_URL: process.env.NEXT_PUBLIC_DOCS_URL,
  NEXT_PUBLIC_PRELAUNCH_MODE: process.env.NEXT_PUBLIC_PRELAUNCH_MODE,
  NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS: process.env.NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS,
});

export const status: Readiness = readiness(env);
export const isLive = status.mode === "live";
export const cluster = env.NEXT_PUBLIC_SOLANA_NETWORK;

/** The values every page explains. Hive's own decisions, not Pearpad's. */
export const PROTOCOL = {
  hiveSharePct: 50,
  ecosystemSharePct: 50,
  targets: 3,
  treasuryFeeSharePct: env.NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS / 100,
  timelockHours: 24,
} as const;
