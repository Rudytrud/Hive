import "server-only";
import { readiness } from "@hive/config";
import { env } from "./env";

/**
 * Readiness for server renders and route handlers. `SOLANA_RPC_URL` is a server secret (the paid RPC).
 * It is read only in this server-only module, so the value is never in the client bundle.
 * The public `isLive` in lib/env.ts cannot see it and stays prelaunch when only the secret is set.
 */
export const status = readiness({ ...env, SOLANA_RPC_URL: process.env.SOLANA_RPC_URL });
export const isLive = status.mode === "live";
