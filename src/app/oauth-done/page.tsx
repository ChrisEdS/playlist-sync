"use client";

import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { formatApiError } from "@/lib/format-error";

function OAuthDoneInner() {
  const params = useSearchParams();
  const connected = params.get("connected");
  const error = params.get("error");
  const failed = Boolean(error);
  const title = failed
    ? "Verbindung fehlgeschlagen"
    : connected === "tidal"
      ? "Tidal verbunden"
      : connected === "spotify_2"
        ? "Spotify-Zweitaccount verbunden"
        : connected
          ? "Spotify verbunden"
          : "Zurück zur App";

  useEffect(() => {
    try {
      window.location.assign("playlist-sync://focus");
    } catch {
      // protocol handler may be missing in a plain browser
    }
  }, []);

  return (
    <main className="min-h-screen grid place-items-center px-6">
      <div className="rise w-full max-w-md rounded-3xl border border-[var(--border)] bg-[var(--bg-panel)]/90 p-8 text-center">
        <p
          className="text-sm uppercase tracking-[0.2em] text-[var(--muted)]"
          style={{ fontFamily: "var(--font-syne), sans-serif" }}
        >
          Playlist Sync
        </p>
        <h1 className="mt-3 text-2xl font-semibold text-white">{title}</h1>
        {failed ? (
          <p className="mt-3 text-sm text-[var(--danger)]">{formatApiError(error)}</p>
        ) : (
          <p className="mt-3 text-sm text-[var(--muted)]">
            Du kannst diesen Browser-Tab schließen. Die Desktop-App übernimmt den Rest.
          </p>
        )}
        <a
          href="playlist-sync://focus"
          className="mt-6 inline-flex items-center justify-center rounded-2xl bg-white px-5 py-2.5 text-sm font-semibold text-black"
        >
          App in den Vordergrund
        </a>
      </div>
    </main>
  );
}

export default function OAuthDonePage() {
  return (
    <Suspense>
      <OAuthDoneInner />
    </Suspense>
  );
}
