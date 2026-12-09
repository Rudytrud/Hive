import { NextResponse } from "next/server";
import { status } from "@/lib/server-status";
export const dynamic = "force-dynamic";
export function GET() {
  return NextResponse.json({ ok: true, mode: status.mode, blockers: status.blockers, database: !!process.env.DATABASE_URL });
}
