import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export * from "./schema";
export { schema };
export type Database = ReturnType<typeof createDb>;

export function createDb(url: string) {
  const client = postgres(url, { max: 5, prepare: false });
  return drizzle(client, { schema });
}

let cached: Database | null = null;
/** Null when no DATABASE_URL is set, so prelaunch deployments run without a database. */
export function getDb(url = process.env.DATABASE_URL): Database | null {
  if (!url) return null;
  cached ??= createDb(url);
  return cached;
}
export * from "./queries";
