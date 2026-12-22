import { createHash, randomBytes } from "crypto";
import { getTidalRedirectUri } from "../env";
import { randomToken } from "../crypto";
import { findBestMatch } from "../matching";
import { asDurationMs, type NormalizedPlaylist, type NormalizedTrack, type TokenBundle } from "./types";
import { getProviderCredentials } from "./credentials";
import { fetchHonoringRateLimit } from "./rate-limit";
import { getDecryptedTokens, saveTokens } from "./tokens";

const AUTH = "https://login.tidal.com/authorize";
const TOKEN = "https://auth.tidal.com/v1/oauth2/token";
const API = "https://openapi.tidal.com/v2";
const SCOPES = [
  "playlists.read",
  "playlists.write",
  "collection.read",
  "collection.write",
  "search.read",
  "user.read",
].join(" ");

function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function tidalAppCreds() {
  const creds = await getProviderCredentials("tidal");
  if (!creds.configured) {
    throw new Error("Tidal Developer App is not configured — add Client ID in Settings");
  }
  return creds;
}

export async function createTidalAuth(): Promise<{
  url: string;
  state: string;
  codeVerifier: string;
}> {
  const { clientId } = await tidalAppCreds();
  const state = randomToken(16);
  const { verifier, challenge } = pkcePair();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: getTidalRedirectUri(),
    scope: SCOPES,
    state,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  return { url: `${AUTH}?${params}`, state, codeVerifier: verifier };
}

export async function exchangeTidalCode(code: string, codeVerifier: string): Promise<TokenBundle> {
  const { clientId, clientSecret } = await tidalAppCreds();
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: getTidalRedirectUri(),
    code_verifier: codeVerifier,
  });
  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`Tidal token exchange failed: ${await res.text()}`);
  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
    user_id?: string | number;
  };
  let displayName: string | undefined;
  let countryCode: string | undefined;
  let providerUserId = data.user_id != null ? String(data.user_id) : undefined;
  try {
    const me = await tidalFetchRaw<{
      data?: { id?: string; attributes?: { username?: string; country?: string } };
    }>("/users/me", data.access_token);
    providerUserId = me.data?.id || providerUserId;
    displayName = me.data?.attributes?.username;
    countryCode = me.data?.attributes?.country;
  } catch {
    // /users/me may vary by API version; tokens still usable
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
    providerUserId,
    displayName: displayName || providerUserId,
    countryCode,
  };
}

async function refreshAccessToken(refreshToken: string): Promise<TokenBundle> {
  const { clientId, clientSecret } = await tidalAppCreds();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  if (clientSecret) body.set("client_secret", clientSecret);
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`Tidal refresh failed: ${await res.text()}`);
  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in: number;
  };
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
  };
}

export async function getTidalAccessToken(): Promise<string> {
  const tokens = await getDecryptedTokens("tidal");
  if (!tokens) throw new Error("Tidal is not connected");
  if (tokens.expiresAt && tokens.expiresAt.getTime() > Date.now() + 60_000) {
    return tokens.accessToken;
  }
  if (!tokens.refreshToken) throw new Error("Tidal refresh token missing — reconnect");
  const refreshed = await refreshAccessToken(tokens.refreshToken);
  await saveTokens("tidal", { ...tokens, ...refreshed });
  return refreshed.accessToken;
}

async function tidalCountry(): Promise<string> {
  return (await getDecryptedTokens("tidal"))?.countryCode || process.env.TIDAL_COUNTRY || "DE";
}

async function tidalRequest(
  path: string,
  init: RequestInit & { accessToken?: string } = {},
): Promise<Response> {
  const { accessToken, headers: extraHeaders, ...rest } = init;
  const token = accessToken || (await getTidalAccessToken());
  const country = await tidalCountry();
  const sep = path.includes("?") ? "&" : "?";
  const url = path.startsWith("http") ? path : `${API}${path}${sep}countryCode=${country}`;
  return fetchHonoringRateLimit("tidal", url, {
    ...rest,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.api+json",
      "Content-Type": "application/vnd.api+json",
      ...extraHeaders,
    },
  });
}

async function tidalFetchRaw<T>(path: string, accessToken?: string): Promise<T> {
  const res = await tidalRequest(path, { accessToken });
  if (!res.ok) throw new Error(`Tidal API ${path}: ${res.status} ${await res.text()}`);
  if (res.status === 204) return {} as T;
  return res.json() as Promise<T>;
}

async function tidalSend(path: string, method: string, body?: unknown): Promise<void> {
  const res = await tidalRequest(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Tidal API ${path}: ${res.status} ${await res.text()}`);
}

type JsonApiList<T> = {
  data: T[];
  included?: Array<Record<string, unknown>>;
  links?: { next?: string | null };
};

type PlaylistResource = {
  id: string;
  type: string;
  attributes?: {
    name?: string;
    numberOfItems?: number;
    image?: { url?: string };
    externalLinks?: Array<{ href?: string }>;
  };
};

type TrackResource = {
  id: string;
  type: string;
  attributes?: {
    title?: string;
    isrc?: string;
    duration?: number;
    artists?: Array<{ name?: string }>;
    album?: { title?: string };
  };
  relationships?: {
    artists?: { data?: Array<{ id: string; type: string }> };
  };
};

function includedName(included: Array<Record<string, unknown>> | undefined, id: string): string | undefined {
  const item = included?.find((i) => i.id === id);
  const attrs = item?.attributes as { name?: string } | undefined;
  return attrs?.name;
}

function trackFromResource(
  t: TrackResource,
  included?: Array<Record<string, unknown>>,
): NormalizedTrack | null {
  if (!t?.id) return null;
  const artistIds = t.relationships?.artists?.data?.map((a: { id: string }) => a.id) || [];
  const artistsFromRel = artistIds
    .map((id: string) => includedName(included, id))
    .filter(Boolean) as string[];
  const attrArtists = t.attributes?.artists
    ?.map((a: { name?: string }) => a.name)
    .filter(Boolean) as string[] | undefined;
  return {
    id: t.id,
    isrc: t.attributes?.isrc,
    title: t.attributes?.title || "Unknown",
    artists: artistsFromRel.length ? artistsFromRel : attrArtists || [],
    durationMs: asDurationMs((Number(t.attributes?.duration) || 0) * 1000),
    album: t.attributes?.album?.title,
  };
}

function normalizePlaylist(p: PlaylistResource): NormalizedPlaylist | null {
  if (!p?.id) return null;
  if (p.type && p.type !== "playlists" && !p.attributes?.name) return null;
  return {
    id: p.id,
    name: p.attributes?.name || "Untitled",
    trackCount: p.attributes?.numberOfItems || 0,
    imageUrl: p.attributes?.image?.url,
    url: p.attributes?.externalLinks?.[0]?.href,
  };
}

async function collectPlaylistPages(startPath: string): Promise<NormalizedPlaylist[]> {
  const items: NormalizedPlaylist[] = [];
  const seen = new Set<string>();
  let path: string | null = startPath;

  while (path) {
    const page: JsonApiList<PlaylistResource> =
      await tidalFetchRaw<JsonApiList<PlaylistResource>>(path);
    const fromIncluded = (page.included || []).filter(
      (i: Record<string, unknown>) => i.type === "playlists",
    ) as PlaylistResource[];
    const candidates: PlaylistResource[] = fromIncluded.length
      ? fromIncluded
      : page.data || [];
    for (const p of candidates) {
      const normalized = normalizePlaylist(p);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      items.push(normalized);
    }
    path = page.links?.next || null;
  }
  return items;
}

export async function listTidalPlaylists(): Promise<NormalizedPlaylist[]> {
  // Owned playlists (primary). `userCollections/.../playlists` is deprecated and 404s.
  try {
    return await collectPlaylistPages(`/playlists?filter[owners.id]=me`);
  } catch (ownedErr) {
    // Fallback: favorited playlists in My Collection
    try {
      return await collectPlaylistPages(
        `/userCollectionPlaylists/me/relationships/items?include=items`,
      );
    } catch {
      throw ownedErr instanceof Error
        ? ownedErr
        : new Error("Failed to list Tidal playlists");
    }
  }
}

export async function getTidalPlaylistTracks(playlistId: string): Promise<NormalizedTrack[]> {
  const tracks: NormalizedTrack[] = [];
  // Tidal v2 OpenAPI specifies include=items for playlists items relationship
  let path: string | null = `/playlists/${playlistId}/relationships/items?include=items`;

  try {
    while (path) {
      const page: JsonApiList<TrackResource> =
        await tidalFetchRaw<JsonApiList<TrackResource>>(path);
      const trackResources =
        (page.included?.filter((i: Record<string, unknown>) => i.type === "tracks") as
          | TrackResource[]
          | undefined) || [];
      const byId = new Map(trackResources.map((t: TrackResource) => [t.id, t]));

      for (const item of page.data || []) {
        const rel = item as {
          id: string;
          type: string;
          relationships?: {
            track?: { data?: { id: string } };
            tracks?: { data?: { id: string } };
          };
        };
        const trackId =
          rel.relationships?.track?.data?.id ||
          rel.relationships?.tracks?.data?.id ||
          (item.type === "tracks" ? item.id : undefined);
        const track = (trackId && byId.get(trackId)) || (item.type === "tracks" ? item : undefined);
        if (!track?.id) continue;

        const artistIds =
          track.relationships?.artists?.data?.map((a: { id: string }) => a.id) || [];
        const artists = artistIds
          .map((id: string) => includedName(page.included, id))
          .filter(Boolean) as string[];
        const attrArtists = track.attributes?.artists
          ?.map((a: { name?: string }) => a.name)
          .filter(Boolean) as string[] | undefined;

        tracks.push({
          id: track.id,
          isrc: track.attributes?.isrc,
          title: track.attributes?.title || "Unknown",
          artists: artists.length ? artists : attrArtists || [],
          durationMs: asDurationMs((Number(track.attributes?.duration) || 0) * 1000),
          album: track.attributes?.album?.title,
        });
      }
      path = page.links?.next || null;
    }
    return tracks;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Rate limits and auth errors must not be retried as a different include path —
    // that only burns more quota and can look like an empty playlist.
    if (message.includes("429") || message.includes(" 401 ") || message.includes(" 403 ")) {
      throw err;
    }
    // If include=items failed, retry without include
    path = `/playlists/${playlistId}/relationships/items`;
    tracks.length = 0;
    while (path) {
      const page: JsonApiList<TrackResource> =
        await tidalFetchRaw<JsonApiList<TrackResource>>(path);
      const trackResources =
        (page.included?.filter((i: Record<string, unknown>) => i.type === "tracks") as
          | TrackResource[]
          | undefined) || [];
      const byId = new Map(trackResources.map((t: TrackResource) => [t.id, t]));

      for (const item of page.data || []) {
        const rel = item as {
          id: string;
          type: string;
          relationships?: {
            track?: { data?: { id: string } };
            tracks?: { data?: { id: string } };
          };
        };
        const trackId =
          rel.relationships?.track?.data?.id ||
          rel.relationships?.tracks?.data?.id ||
          (item.type === "tracks" ? item.id : undefined);
        const track = (trackId && byId.get(trackId)) || (item.type === "tracks" ? item : undefined);
        if (!track?.id) continue;

        const artistIds =
          track.relationships?.artists?.data?.map((a: { id: string }) => a.id) || [];
        const artists = artistIds
          .map((id: string) => includedName(page.included, id))
          .filter(Boolean) as string[];
        const attrArtists = track.attributes?.artists
          ?.map((a: { name?: string }) => a.name)
          .filter(Boolean) as string[] | undefined;

        tracks.push({
          id: track.id,
          isrc: track.attributes?.isrc,
          title: track.attributes?.title || "Unknown",
          artists: artists.length ? artists : attrArtists || [],
          durationMs: asDurationMs((Number(track.attributes?.duration) || 0) * 1000),
          album: track.attributes?.album?.title,
        });
      }
      path = page.links?.next || null;
    }
    return tracks;
  }
}

export async function createTidalPlaylist(name: string): Promise<NormalizedPlaylist> {
  const res = await tidalRequest("/playlists", {
    method: "POST",
    body: JSON.stringify({
      data: {
        type: "playlists",
        attributes: {
          name,
          description: "Synced by Playlist Sync",
          privacy: "PRIVATE",
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`Create Tidal playlist failed: ${await res.text()}`);
  const json = (await res.json()) as { data: PlaylistResource };
  return {
    id: json.data.id,
    name: json.data.attributes?.name || name,
    trackCount: 0,
    url: json.data.attributes?.externalLinks?.[0]?.href,
  };
}

export async function addTracksToTidalPlaylist(playlistId: string, trackIds: string[]) {
  if (!trackIds.length) return;
  for (let i = 0; i < trackIds.length; i += 20) {
    const chunk = trackIds.slice(i, i + 20);
    await tidalSend(`/playlists/${playlistId}/relationships/items`, "POST", {
      data: chunk.map((id) => ({ type: "tracks", id })),
    });
  }
}

export async function removeTracksFromTidalPlaylist(playlistId: string, trackIds: string[]) {
  if (!trackIds.length) return;
  for (let i = 0; i < trackIds.length; i += 20) {
    const chunk = trackIds.slice(i, i + 20);
    await tidalSend(`/playlists/${playlistId}/relationships/items`, "DELETE", {
      data: chunk.map((id) => ({ type: "tracks", id })),
    });
  }
}

/** Tidal OpenAPI: /searchResults/{q}/relationships/tracks only allows include=tracks. */
function mapSearchTracks(
  data: { data?: TrackResource[]; included?: Array<Record<string, unknown>> },
  fallbackTitle: string,
  fallbackArtists: string[] = [],
): NormalizedTrack[] {
  const byId = new Map<string, TrackResource>();
  for (const item of data.included || []) {
    if (item.type === "tracks" && typeof item.id === "string") {
      byId.set(item.id, item as TrackResource);
    }
  }
  const refs = data.data?.length ? data.data : [...byId.values()];
  return refs
    .map((ref) => {
      const t = byId.get(ref.id) || (ref.type === "tracks" ? ref : undefined);
      if (!t?.id) return null;
      return {
        id: t.id,
        isrc: t.attributes?.isrc,
        title: t.attributes?.title || fallbackTitle,
        artists:
          (t.attributes?.artists?.map((a) => a.name).filter(Boolean) as string[]) ||
          fallbackArtists,
        durationMs: asDurationMs((Number(t.attributes?.duration) || 0) * 1000),
        album: t.attributes?.album?.title,
      } satisfies NormalizedTrack;
    })
    .filter(Boolean) as NormalizedTrack[];
}

async function searchTidalTrackCandidates(query: string): Promise<NormalizedTrack[]> {
  const data = await tidalFetchRaw<{
    data?: TrackResource[];
    included?: Array<Record<string, unknown>>;
  }>(`/searchResults/${encodeURIComponent(query)}/relationships/tracks?include=tracks`);
  return mapSearchTracks(data, query);
}

const ISRC_BATCH = 20;

function collectTracksByIsrc(
  page: JsonApiList<TrackResource>,
  out: Map<string, NormalizedTrack[]>,
) {
  const resources = [
    ...(page.data || []),
    ...((page.included?.filter((item) => item.type === "tracks") as TrackResource[] | undefined) ||
      []),
  ];
  for (const resource of resources) {
    const track = trackFromResource(resource, page.included);
    const isrc = track?.isrc?.toUpperCase();
    if (!track || !isrc) continue;
    const list = out.get(isrc) || [];
    if (!list.some((existing) => existing.id === track.id)) list.push(track);
    out.set(isrc, list);
  }
}

async function collectIsrcPages(startPath: string, found: Map<string, NormalizedTrack[]>) {
  let next: string | null = startPath;
  while (next) {
    const page: JsonApiList<TrackResource> = await tidalFetchRaw(next);
    collectTracksByIsrc(page, found);
    next = page.links?.next ?? null;
  }
}

async function lookupIsrcChunk(isrcs: string[]): Promise<Map<string, NormalizedTrack[]>> {
  const found = new Map<string, NormalizedTrack[]>();
  const filter = isrcs.map(encodeURIComponent).join(",");
  try {
    await collectIsrcPages(`/tracks?filter[isrc]=${filter}&include=artists`, found);
    return found;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("429") || message.includes(" 401 ") || message.includes(" 503 ")) {
      throw err;
    }
    for (const isrc of isrcs) {
      try {
        await collectIsrcPages(
          `/tracks?filter[isrc]=${encodeURIComponent(isrc)}&include=artists`,
          found,
        );
      } catch (inner) {
        const innerMessage = inner instanceof Error ? inner.message : String(inner);
        if (
          innerMessage.includes("429") ||
          innerMessage.includes(" 401 ") ||
          innerMessage.includes(" 503 ")
        ) {
          throw inner;
        }
      }
    }
    return found;
  }
}

/** Catalog lookup — up to 20 ISRCs per request, not the search endpoint. */
export async function lookupTidalTracksByIsrc(
  isrcs: string[],
  hints?: Map<string, NormalizedTrack>,
): Promise<Map<string, NormalizedTrack>> {
  const unique = [...new Set(isrcs.map((code) => code.trim().toUpperCase()).filter(Boolean))];
  const matched = new Map<string, NormalizedTrack>();
  for (let i = 0; i < unique.length; i += ISRC_BATCH) {
    const chunk = unique.slice(i, i + ISRC_BATCH);
    const found = await lookupIsrcChunk(chunk);
    for (const isrc of chunk) {
      const candidates = found.get(isrc) || [];
      if (!candidates.length) continue;
      const hint = hints?.get(isrc);
      const pick = hint ? findBestMatch(hint, candidates) : candidates[0];
      if (pick) matched.set(isrc, pick);
    }
  }
  return matched;
}

export async function searchTidalTrack(
  track: NormalizedTrack,
  opts?: { isrcChecked?: boolean },
): Promise<NormalizedTrack | null> {
  if (track.isrc && !opts?.isrcChecked) {
    const isrc = track.isrc.toUpperCase();
    const catalog = await lookupTidalTracksByIsrc([isrc], new Map([[isrc, track]]));
    const hit = catalog.get(isrc);
    if (hit) return hit;
  }

  const query = `${track.title} ${track.artists[0] || ""}`.trim();
  if (!query) return null;
  const candidates = await searchTidalTrackCandidates(query);
  return findBestMatch(track, candidates);
}

export async function searchTidalTracksByQuery(query: string): Promise<NormalizedTrack[]> {
  return (await searchTidalTrackCandidates(query)).slice(0, 8);
}
