import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { loadServerEnv } from "@hive/config";
import { count, gt } from "drizzle-orm";
import { getDb, metadataBlobs } from "@hive/database";
import { isLive } from "@/lib/server-status";
import { imageProblem, launchSchema } from "@/lib/launch-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const hits = new Map<string, number[]>();
/** Best-effort per-IP limit. A serverless instance only sees its own traffic; put a real limiter in front for production. */
function limited(ip: string, max = 6, windowMs = 60_000): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > max;
}
const DB_IMAGE_MAX_BYTES = 512 * 1024;
const DB_MAX_PER_HOUR = 60;
const DB_MAX_TOTAL = 2_000;
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/**
 * Stores the image and the metadata JSON and returns the metadata URI: IPFS through Pinata in production, or this
 * deployment's own database (METADATA_STORAGE=database) on devnet and previews.
 */
export async function POST(req: Request) {
  if (!isLive) return fail(403, "Launching is disabled until Hive is configured.");
  const env = loadServerEnv();
  const useDb = env.METADATA_STORAGE === "database" && !!env.DATABASE_URL;
  if (!useDb && (env.METADATA_STORAGE !== "pinata" || !env.PINATA_JWT)) return fail(503, "Metadata storage is not configured on this deployment.");
  if (limited(req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown")) return fail(429, "Too many uploads. Wait a minute and try again.");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, "Send the form as multipart data.");
  }
  const parsed = launchSchema.safeParse(Object.fromEntries(["name", "symbol", "description", "website", "x", "telegram", "initialBuy"].map((k) => [k, String(form.get(k) ?? "")])));
  if (!parsed.success) return fail(400, parsed.error.issues[0].message);
  const image = form.get("image");
  const file = image instanceof File ? image : null;
  const problem = imageProblem(file);
  if (problem || !file) return fail(400, problem ?? "Add an image for the token.");

  const d = parsed.data;
  const extra = {
    showName: true,
    createdOn: process.env.NEXT_PUBLIC_APP_URL ?? "Hive",
    ...(d.website && { website: d.website }),
    ...(d.x && { twitter: d.x }),
    ...(d.telegram && { telegram: d.telegram }),
  };

  if (useDb) {
    const db = getDb();
    if (!db) return fail(503, "Metadata storage is not configured on this deployment.");
    // Database storage is for devnet and previews. Bound what anonymous uploads can add: small images only, and a
    // deployment-wide hourly and total row cap (the per-IP limiter above is per instance and best-effort).
    if (file.size > DB_IMAGE_MAX_BYTES) return fail(400, "On this deployment images are limited to 512 KB. Use a smaller file.");
    try {
      const hourAgo = new Date(Date.now() - 3_600_000);
      const [[recent], [total]] = await Promise.all([
        db.select({ n: count() }).from(metadataBlobs).where(gt(metadataBlobs.createdAt, hourAgo)),
        db.select({ n: count() }).from(metadataBlobs),
      ]);
      if (recent.n >= DB_MAX_PER_HOUR || total.n >= DB_MAX_TOTAL) return fail(429, "Uploads are paused on this deployment. Try again later.");
      const id = randomUUID();
      const origin = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || new URL(req.url).origin;
      const imageUrl = `${origin}/api/metadata/${id}/image`;
      const metadata = { name: d.name, symbol: d.symbol, description: d.description, image: imageUrl, ...extra };
      const bytes = Buffer.from(await file.arrayBuffer());
      await db.insert(metadataBlobs).values({ id, metadata, imageType: file.type, imageBase64: bytes.toString("base64") });
      return NextResponse.json({ uri: `${origin}/api/metadata/${id}`, image: imageUrl });
    } catch (err) {
      console.error("[metadata]", err instanceof Error ? err.message : err);
      return fail(502, "The image could not be stored. Nothing was sent to your wallet. Try again.");
    }
  }

  const auth = { Authorization: `Bearer ${env.PINATA_JWT}` };
  try {
    const up = new FormData();
    up.append("file", file, `token.${file.type.split("/")[1]}`);
    const imgRes = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", { method: "POST", headers: auth, body: up });
    if (!imgRes.ok) throw new Error(`image upload ${imgRes.status}`);
    const imageCid = ((await imgRes.json()) as { IpfsHash: string }).IpfsHash;
    const metadata = { name: d.name, symbol: d.symbol, description: d.description, image: `https://ipfs.io/ipfs/${imageCid}`, ...extra };
    const metaRes = await fetch("https://api.pinata.cloud/pinning/pinJSONToIPFS", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ pinataContent: metadata, pinataMetadata: { name: `${d.symbol}-metadata.json` } }),
    });
    if (!metaRes.ok) throw new Error(`metadata upload ${metaRes.status}`);
    const cid = ((await metaRes.json()) as { IpfsHash: string }).IpfsHash;
    return NextResponse.json({ uri: `https://ipfs.io/ipfs/${cid}`, image: metadata.image });
  } catch (err) {
    console.error("[metadata]", err instanceof Error ? err.message : err);
    return fail(502, "The image could not be stored. Nothing was sent to your wallet. Try again.");
  }
}
