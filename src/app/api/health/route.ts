import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { isDesktopApp } from "@/lib/runtime";

/** Cheap readiness probe. Desktop warms PGlite without blocking the window. */
export async function GET() {
  if (isDesktopApp()) {
    void getDb().catch((err) => {
      console.error("database warmup failed", err);
    });
  }
  return NextResponse.json({ ok: true });
}
