"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatApiError } from "@/lib/format-error";

export type StatusPayload = {
  connections: {
    spotify: { connected: boolean; displayName?: string | null; userId?: string | null };
    spotify_2?: { connected: boolean; displayName?: string | null; userId?: string | null };
    tidal: { connected: boolean; displayName?: string | null; userId?: string | null };
  };
  credentials?: {
    spotify: { configured: boolean };
    tidal: { configured: boolean };
  };
  setup?: {
    spotifyKeys: boolean;
    tidalKeys: boolean;
    spotifyConnected: boolean;
    spotify2Connected?: boolean;
    tidalConnected: boolean;
    hasPairs: boolean;
    pinDisabled: boolean;
    desktop?: boolean;
    ready: boolean;
  };
  pairs: Array<{
    id: string;
    name: string;
    pairType?: string;
    songCount: number;
    matchedCount: number;
    unmatchedCount: number;
    progressPercent: number;
    status: string;
    syncMode?: string;
    coverImages: string[] | null;
    lastSyncedAt: string | null;
    lastError: string | null;
    enabled: number;
    spotifyPlaylistId?: string | null;
    tidalPlaylistId?: string | null;
    spotify2PlaylistId?: string | null;
    spotifyPlaylistUrl?: string | null;
    tidalPlaylistUrl?: string | null;
    spotify2PlaylistUrl?: string | null;
    heldRemovals?: Array<{ title: string; artists: string[]; from: string }> | null;
    unmatchedTracks?: Array<{ title: string; artists: string[]; side: string }> | null;
  }>;
  jobs: Array<{
    id: string;
    pairId: string | null;
    status: string;
    currentTrack: string | null;
    message: string | null;
    total: number;
    processed: number;
    matched: number;
    unmatched: number;
  }>;
  queue?: { queued: number; running: number };
  activeJob: StatusPayload["jobs"][number] | null;
  activePair: StatusPayload["pairs"][number] | null;
  summary: {
    totalPlaylists: number;
    totalSongs: number;
    overallProgress: number;
  };
};

const IDLE_POLL_MS = 8_000;
const ACTIVE_POLL_MS = 1_500;
const HIDDEN_POLL_MS = 20_000;

export function useStatus(pollMs = IDLE_POLL_MS) {
  const [data, setData] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dataRef = useRef<StatusPayload | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/status");
      if (!res.ok) {
        const body = await res.text();
        throw new Error(formatApiError(body, "Status konnte nicht geladen werden"));
      }
      const next = (await res.json()) as StatusPayload;
      dataRef.current = next;
      setData(next);
      setError(null);
    } catch (e) {
      setError(formatApiError(e, "Status konnte nicht geladen werden"));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const delayFor = () => {
      if (typeof document !== "undefined" && document.hidden) return HIDDEN_POLL_MS;
      const current = dataRef.current;
      const busy =
        (current?.queue?.running || 0) > 0 ||
        current?.activeJob?.status === "running" ||
        current?.pairs.some((pair) => pair.status === "syncing" || pair.status === "matching");
      return busy ? ACTIVE_POLL_MS : pollMs;
    };

    const tick = async () => {
      if (cancelled) return;
      await refresh();
      if (cancelled) return;
      timer = setTimeout(tick, delayFor());
    };

    const onVisibility = () => {
      if (cancelled || document.hidden) return;
      if (timer) clearTimeout(timer);
      void tick();
    };

    void tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh, pollMs]);

  return { data, error, refresh };
}
