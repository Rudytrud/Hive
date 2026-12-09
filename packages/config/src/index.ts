import { z } from "zod";
import { isBase58Address } from "@hive/shared";

const address = z
  .string()
  .trim()
  .refine((v) => isBase58Address(v), "must be a base58 Solana address");
const optionalAddress = z.preprocess((v) => (v === "" ? undefined : v), address.optional());
const optionalUrl = z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional());
const bool = z.preprocess((v) => (typeof v === "string" ? v.toLowerCase() === "true" : v), z.boolean());
const bigintString = z.string().regex(/^\d+$/).transform((v) => BigInt(v));

/** Values safe to expose to the browser. */
export const publicEnvSchema = z.object({
  NEXT_PUBLIC_SOLANA_NETWORK: z.enum(["mainnet-beta", "devnet", "localnet"]).default("mainnet-beta"),
  NEXT_PUBLIC_SOLANA_RPC_URL: optionalUrl,
  NEXT_PUBLIC_HIVE_MINT: optionalAddress,
  /**
   * Where creator fees go: the dev wallet that launches $HIVE and the genesis coins (Pip's 73ko... on mainnet, the
   * default when this is unset on mainnet-beta). Pip buys back and burns $HIVE from it on /admin/burn.
   */
  NEXT_PUBLIC_HIVE_FEE_WALLET: optionalAddress,
  /** Legacy (on-chain vault program, not deployed for mainnet): ignored by the launch path; the legacy keeper/indexer use it if set. Kept so old previews still parse. */
  NEXT_PUBLIC_HIVE_PROGRAM_ID: optionalAddress,
  /** Legacy (vault PDA of the program above): ignored by the launch path. */
  NEXT_PUBLIC_TREASURY_PDA: optionalAddress,
  NEXT_PUBLIC_APP_URL: optionalUrl,
  NEXT_PUBLIC_X_URL: optionalUrl,
  NEXT_PUBLIC_GITHUB_URL: optionalUrl,
  NEXT_PUBLIC_DOCS_URL: optionalUrl,
  NEXT_PUBLIC_PRELAUNCH_MODE: bool.default(true),
  /** Share of a Hive-launched coin's creator fees routed to the treasury. Decided: 2000 (20%). */
  NEXT_PUBLIC_TREASURY_FEE_SHARE_BPS: z.coerce.number().int().min(0).max(10_000).default(2000),
});
export type PublicEnv = z.infer<typeof publicEnvSchema>;

export const serverEnvSchema = publicEnvSchema.extend({
  SOLANA_RPC_URL: optionalUrl,
  SOLANA_RPC_FALLBACK_URLS: z.string().optional(),
  HELIUS_API_KEY: z.string().optional(),
  DATABASE_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
  METADATA_STORAGE: z.enum(["pinata", "database", "none"]).default("none"),
  PINATA_JWT: z.string().optional(),
  PINATA_GATEWAY: z.string().default("https://gateway.pinata.cloud"),
});
export type ServerEnv = z.infer<typeof serverEnvSchema>;

export const keeperEnvSchema = serverEnvSchema.extend({
  /** Path to the keeper keypair file. Never the key itself, never committed. */
  KEEPER_KEYPAIR_PATH: z.string().optional(),
  /** Hosted keeper only (serverless cron, no filesystem): the keeper key as a JSON byte array, stored as a secret env var. */
  KEEPER_SECRET_KEY: z.string().optional(),
  /** Shared secret the cron trigger sends as `Authorization: Bearer <CRON_SECRET>` to /api/cron/*. */
  CRON_SECRET: z.string().optional(),
  KEEPER_DRY_RUN: bool.default(true),
  KEEPER_POLL_SECONDS: z.coerce.number().int().min(10).default(60),
  /** Smallest vault balance (lamports) that starts a cycle. UNRESOLVED default. */
  CYCLE_MIN_VAULT_LAMPORTS: bigintString.default("1000000000"),
  /** Minimum seconds between cycles. UNRESOLVED default. */
  CYCLE_MIN_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(3600),
  /** Hard cap on lamports spent in one cycle. Enforced on-chain too. */
  CYCLE_MAX_SPEND_LAMPORTS: bigintString.default("5000000000"),
  MAX_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(2000).default(300),
  ALERT_WEBHOOK_URL: optionalUrl,
  HEALTH_PORT: z.coerce.number().int().default(8787),
  /** Optional address lookup table with the static accounts of buy transactions (keeps them under 1232 bytes). */
  KEEPER_LOOKUP_TABLE: z.string().optional(),
  /** Ranking overrides for devnet testing only. Unset = the documented defaults. */
  RANKING_MIN_REAL_BUYERS: z.coerce.number().int().min(1).optional(),
  RANKING_MIN_AGE_SLOTS: z.coerce.number().int().min(0).optional(),
});
export type KeeperEnv = z.infer<typeof keeperEnvSchema>;

function parse<T extends z.ZodTypeAny>(schema: T, source: Record<string, string | undefined>, label: string): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid ${label} environment:\n${lines}`);
  }
  return result.data;
}

export const loadPublicEnv = (src: Record<string, string | undefined>) => parse(publicEnvSchema, src, "public");
export const loadServerEnv = (src: Record<string, string | undefined> = process.env) => parse(serverEnvSchema, src, "server");
export const loadKeeperEnv = (src: Record<string, string | undefined> = process.env) => parse(keeperEnvSchema, src, "keeper");

export interface Readiness {
  mode: "prelaunch" | "live";
  /** Why live functionality is off. Empty when live. */
  blockers: string[];
}

/**
 * Live mode needs the flag off AND every dependency present.
 * A missing piece keeps the app in prelaunch no matter what the flag says.
 */
export function readiness(env: PublicEnv & Partial<ServerEnv>): Readiness {
  const blockers: string[] = [];
  if (env.NEXT_PUBLIC_PRELAUNCH_MODE) blockers.push("Prelaunch mode is on.");
  if (!env.NEXT_PUBLIC_HIVE_MINT) blockers.push("The $HIVE mint is not configured.");
  // No on-chain program: creator fees go to the dev wallet (feeWallet below).
  if (!feeWallet(env)) blockers.push("The fee wallet (NEXT_PUBLIC_HIVE_FEE_WALLET) is not configured.");
  if (!env.NEXT_PUBLIC_SOLANA_RPC_URL && !env.SOLANA_RPC_URL) blockers.push("No Solana RPC URL is configured.");
  return { mode: blockers.length === 0 ? "live" : "prelaunch", blockers };
}

/** Pip's mainnet dev wallet: launches $HIVE and the genesis coins, receives their creator fees, burns from /admin/burn. */
export const DEFAULT_MAINNET_FEE_WALLET = "73koKSmCCZpaRkx4hKoB54m3FYxCnQSSpwDqSYukhZMw";

/** Where creator fees go: NEXT_PUBLIC_HIVE_FEE_WALLET, else the mainnet dev wallet on mainnet-beta (none elsewhere). */
export function feeWallet(env: Pick<PublicEnv, "NEXT_PUBLIC_HIVE_FEE_WALLET" | "NEXT_PUBLIC_SOLANA_NETWORK">): string | undefined {
  return env.NEXT_PUBLIC_HIVE_FEE_WALLET || (env.NEXT_PUBLIC_SOLANA_NETWORK === "mainnet-beta" ? DEFAULT_MAINNET_FEE_WALLET : undefined);
}

export function rpcUrls(env: ServerEnv): string[] {
  const urls = [env.SOLANA_RPC_URL, env.NEXT_PUBLIC_SOLANA_RPC_URL, ...(env.SOLANA_RPC_FALLBACK_URLS?.split(",") ?? [])]
    .map((u) => u?.trim())
    .filter((u): u is string => !!u);
  return [...new Set(urls)];
}
