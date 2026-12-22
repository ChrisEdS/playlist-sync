import { isDesktopApp } from "../runtime";

const INTERVAL_MS: Record<string, number> = {
  tidal: 1_200,
  spotify: 150,
};

/** Burst 429s with a short Retry-After stay inside the same request. */
const MAX_INLINE_RETRIES = 4;
const INLINE_RETRY_MAX_MS = 20_000;
const MAX_RETRY_AFTER_MS = 60 * 60_000;

export class ProviderRateLimitError extends Error {
  readonly provider: string;
  readonly retryAfterMs: number;
  readonly quota: boolean;

  constructor(provider: string, retryAfterMs: number, quota: boolean) {
    super(
      quota
        ? `API-Limit erreicht (429 QUOTA_EXCEEDED ${provider}).`
        : `API-Limit erreicht (429 ${provider}).`,
    );
    this.name = "ProviderRateLimitError";
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
    this.quota = quota;
  }
}

type Bucket = {
  tail: Promise<void>;
  nextAllowedAt: number;
};

function store() {
  const g = globalThis as typeof globalThis & {
    __playlistSyncRate?: Map<string, Bucket>;
  };
  if (!g.__playlistSyncRate) g.__playlistSyncRate = new Map();
  return g.__playlistSyncRate;
}

function bucket(provider: string): Bucket {
  const map = store();
  let current = map.get(provider);
  if (!current) {
    current = { tail: Promise.resolve(), nextAllowedAt: 0 };
    map.set(provider, current);
  }
  return current;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function pauseProvider(provider: string, ms: number) {
  const current = bucket(provider);
  current.nextAllowedAt = Math.max(current.nextAllowedAt, Date.now() + ms);
}

export async function waitForProvider(provider: string): Promise<void> {
  const interval = INTERVAL_MS[provider] ?? 250;
  const current = bucket(provider);
  const run = current.tail.then(async () => {
    const wait = Math.max(0, current.nextAllowedAt - Date.now());
    if (wait > 0) await sleep(wait);
    current.nextAllowedAt = Date.now() + interval;
  });
  current.tail = run.catch(() => undefined);
  await run;
}

export function retryAfterMs(res: Response, attempt: number): number {
  const header = res.headers.get("retry-after") || res.headers.get("Retry-After");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.max(seconds * 1000, 1_000), MAX_RETRY_AFTER_MS);
    }
    const when = Date.parse(header);
    if (!Number.isNaN(when)) {
      return Math.min(Math.max(when - Date.now(), 1_000), MAX_RETRY_AFTER_MS);
    }
  }
  return Math.min(MAX_RETRY_AFTER_MS, 20_000 * 2 ** attempt);
}

function quotaExceeded(body: string): boolean {
  return body.includes("QUOTA_EXCEEDED");
}

/**
 * Fetch that serializes per provider.
 * A short 429 is waited out and retried. A long Retry-After or a Spotify
 * development quota throws ProviderRateLimitError so the sync can save the
 * tracks it already matched and continue the same playlist later.
 */
export async function fetchHonoringRateLimit(
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  // Desktop can sit through a normal Retry-After. Vercel functions cannot.
  const maxInline = isDesktopApp() ? 90_000 : INLINE_RETRY_MAX_MS;
  const maxAttempts = isDesktopApp() ? 12 : MAX_INLINE_RETRIES;
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    await waitForProvider(provider);
    const res = await fetch(url, init);
    if (res.status !== 429 && res.status !== 503) return res;
    const wait = retryAfterMs(res, attempt);
    const body = await res.text().catch(() => "");
    const quota = quotaExceeded(body);
    pauseProvider(provider, wait);
    if (!quota && wait <= maxInline && attempt < maxAttempts) {
      continue;
    }
    throw new ProviderRateLimitError(provider, wait, quota);
  }
  throw new ProviderRateLimitError(provider, maxInline, false);
}
