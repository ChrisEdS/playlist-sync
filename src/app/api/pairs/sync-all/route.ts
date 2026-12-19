import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api";
import { keepAlive } from "@/lib/runtime";
import { enqueueEnabledPairs, kickQueue } from "@/lib/sync/queue";

export const maxDuration = 300;

export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { resume?: boolean };

  if (body.resume) {
    keepAlive(kickQueue());
    return NextResponse.json({ ok: true, resumed: true });
  }

  const jobs = await enqueueEnabledPairs("Nacheinander eingereiht…");
  keepAlive(kickQueue());

  return NextResponse.json({
    ok: true,
    queued: jobs.length,
    jobIds: jobs.map((job) => job.id),
  });
}
