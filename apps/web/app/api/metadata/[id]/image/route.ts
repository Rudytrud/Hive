import { eq } from "drizzle-orm";
import { getDb, metadataBlobs } from "@hive/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[0-9a-f-]{36}$/;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Token image stored with METADATA_STORAGE=database. Only the four allowed image types are ever served. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  if (!db || !ID.test(id)) return new Response("Not found", { status: 404 });
  const [row] = await db
    .select({ type: metadataBlobs.imageType, data: metadataBlobs.imageBase64 })
    .from(metadataBlobs)
    .where(eq(metadataBlobs.id, id))
    .limit(1);
  if (!row || !TYPES.has(row.type)) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(row.data, "base64"), {
    headers: { "content-type": row.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
  });
}
