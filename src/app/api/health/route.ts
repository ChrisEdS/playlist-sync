import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { isDesktopApp } from "@/lib/runtime";

/** Cheap readiness probe. On desktop this also warms PGlite once. */
export async function GET() {
  if (isDesktopApp()) {
    await getDb();
  }
  return NextResponse.json({ ok: true });
}
