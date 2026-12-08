import { NextResponse } from "next/server";
import { getSnapshot } from "@/lib/data";
export const dynamic = "force-dynamic";

/** The exact bytes that were hashed and committed on-chain, so sha256(body) can be checked against the cycle account. */
export async function GET(_req: Request, { params }: { params: Promise<{ cycle: string }> }) {
  const { cycle } = await params;
  if (!/^\d{1,12}$/.test(cycle)) return NextResponse.json({ error: "Cycle must be a number." }, { status: 400 });
  const res = await getSnapshot(Number(cycle));
  if (res.state === "prelaunch") return NextResponse.json({ error: "No cycles exist yet. Hive is in prelaunch." }, { status: 404 });
  if (res.state === "error") return NextResponse.json({ error: res.message }, { status: 503 });
  if (!res.data) return NextResponse.json({ error: `No snapshot is stored for cycle ${cycle}.` }, { status: 404 });
  return new NextResponse(res.data.canonicalJson, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="hive-cycle-${cycle}-snapshot.json"`,
      "x-snapshot-sha256": res.data.hash,
      "x-ranking-strategy": res.data.strategy,
    },
  });
}
