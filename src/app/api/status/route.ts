import { NextResponse } from "next/server";
import { desc, eq, inArray } from "drizzle-orm";
import { requireAuth } from "@/lib/api";
import { isAppPinDisabled } from "@/lib/auth-mode";
import { getDb, schema } from "@/lib/db";
import { credentialsStatus } from "@/lib/providers/credentials";
import { connectionStatus } from "@/lib/providers/tokens";
import { isDesktopApp, keepAlive } from "@/lib/runtime";
import { kickQueue, recoverStaleJobs } from "@/lib/sync/queue";

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;

  try {
    const db = await getDb();
    await recoverStaleJobs();

    const pairColumns = {
      id: schema.playlistPairs.id,
      name: schema.playlistPairs.name,
      pairType: schema.playlistPairs.pairType,
      songCount: schema.playlistPairs.songCount,
      matchedCount: schema.playlistPairs.matchedCount,
      unmatchedCount: schema.playlistPairs.unmatchedCount,
      progressPercent: schema.playlistPairs.progressPercent,
      status: schema.playlistPairs.status,
      syncMode: schema.playlistPairs.syncMode,
      coverImages: schema.playlistPairs.coverImages,
      lastSyncedAt: schema.playlistPairs.lastSyncedAt,
      lastError: schema.playlistPairs.lastError,
      enabled: schema.playlistPairs.enabled,
      spotifyPlaylistId: schema.playlistPairs.spotifyPlaylistId,
      tidalPlaylistId: schema.playlistPairs.tidalPlaylistId,
      spotify2PlaylistId: schema.playlistPairs.spotify2PlaylistId,
      spotifyPlaylistUrl: schema.playlistPairs.spotifyPlaylistUrl,
      tidalPlaylistUrl: schema.playlistPairs.tidalPlaylistUrl,
      spotify2PlaylistUrl: schema.playlistPairs.spotify2PlaylistUrl,
      heldRemovals: schema.playlistPairs.heldRemovals,
    };

    const [connections, pairs, jobs, credentials] = await Promise.all([
      connectionStatus(),
      db
        .select(pairColumns)
        .from(schema.playlistPairs)
        .orderBy(desc(schema.playlistPairs.createdAt)),
      db
        .select({
          id: schema.syncJobs.id,
          pairId: schema.syncJobs.pairId,
          type: schema.syncJobs.type,
          status: schema.syncJobs.status,
          currentTrack: schema.syncJobs.currentTrack,
          message: schema.syncJobs.message,
          total: schema.syncJobs.total,
          processed: schema.syncJobs.processed,
          matched: schema.syncJobs.matched,
          unmatched: schema.syncJobs.unmatched,
          startedAt: schema.syncJobs.startedAt,
          createdAt: schema.syncJobs.createdAt,
        })
        .from(schema.syncJobs)
        .orderBy(desc(schema.syncJobs.createdAt))
        .limit(20),
      credentialsStatus(),
    ]);

    const visibleJobs = jobs.filter((job) => job.type !== "gap");
    const activeJob =
      visibleJobs.find((j) => j.status === "running") ||
      visibleJobs.find((j) => j.status === "queued") ||
      null;
    const activePair = activeJob?.pairId
      ? pairs.find((p) => p.id === activeJob.pairId) || null
      : pairs.find((p) => p.status === "syncing" || p.status === "matching") || null;

    const totalPlaylists = pairs.length;
    const totalSongs = pairs.reduce((sum, p) => sum + (p.songCount || 0), 0);
    const overallProgress =
      totalPlaylists === 0
        ? 0
        : Math.round(
            pairs.reduce((sum, p) => sum + (p.progressPercent || 0), 0) / totalPlaylists,
          );

    const spotify1Ready =
      credentials.spotify.configured && Boolean(connections.spotify.connected);
    const spotify2Connected = Boolean(connections.spotify_2?.connected);
    const tidalReady = credentials.tidal.configured && Boolean(connections.tidal.connected);

    const setup = {
      spotifyKeys: credentials.spotify.configured,
      tidalKeys: credentials.tidal.configured,
      spotifyConnected: Boolean(connections.spotify.connected),
      spotify2Connected,
      tidalConnected: Boolean(connections.tidal.connected),
      hasPairs: pairs.length > 0,
      pinDisabled: isAppPinDisabled(),
      desktop: isDesktopApp(),
      ready: spotify1Ready && (tidalReady || spotify2Connected),
    };

    const openJobs = await db
      .select({
        id: schema.syncJobs.id,
        status: schema.syncJobs.status,
        type: schema.syncJobs.type,
        startedAt: schema.syncJobs.startedAt,
      })
      .from(schema.syncJobs)
      .where(inArray(schema.syncJobs.status, ["queued", "running"]))
      .limit(100);
    const now = Date.now();
    for (const job of openJobs) {
      const started = job.startedAt ? new Date(job.startedAt).getTime() : 0;
      if (job.type === "gap" && started && now - started > 20_000) {
        await db.delete(schema.syncJobs).where(eq(schema.syncJobs.id, job.id));
      }
    }
    const liveJobs = openJobs.filter((job) => {
      if (job.type !== "gap") return true;
      const started = job.startedAt ? new Date(job.startedAt).getTime() : 0;
      return Boolean(started) && now - started <= 20_000;
    });
    const queuedCount = liveJobs.filter((job) => job.status === "queued").length;
    const runningCount = liveJobs.filter((job) => job.status === "running").length;
    // Serverless drains die between invocations — keep the queue moving when the
    // dashboard is open and nothing is actively running.
    if (queuedCount > 0 && runningCount === 0) {
      keepAlive(kickQueue());
    }

    return NextResponse.json({
      connections,
      credentials,
      pairs,
      jobs: visibleJobs,
      activeJob,
      activePair,
      queue: { queued: queuedCount, running: runningCount },
      setup,
      summary: {
        totalPlaylists,
        totalSongs,
        overallProgress,
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Status failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
