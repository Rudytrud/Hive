import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, metadataBlobs } from "@hive/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[0-9a-f-]{36}$/;

/** Token metadata JSON stored with METADATA_STORAGE=database. Immutable once written. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  if (!db || !ID.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const [row] = await db.select({ metadata: metadataBlobs.metadata }).from(metadataBlobs).where(eq(metadataBlobs.id, id)).limit(1);
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(row.metadata, { headers: { "cache-control": "public, max-age=31536000, immutable" } });
}
