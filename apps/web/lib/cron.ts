import "server-only";
import { timingSafeEqual } from "node:crypto";

/**
 * Hosted keeper/indexer ticks are plain routes a scheduler calls with `Authorization: Bearer <CRON_SECRET>`.
 * Without CRON_SECRET the routes are off, so a deployment that never configured them exposes nothing.
 */
export function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

export const unauthorized = () => new Response("not found", { status: 404 });
