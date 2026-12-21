const INTERVAL_MS: Record<string, number> = {
  tidal: 1_200,
  spotify: 150,
};

const MAX_RETRIES = 6;
const MAX_RETRY_AFTER_MS = 2 * 60_000;
const GIVE_UP_PAUSE_MS = 3 * 60_000;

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

/** Fetch that serializes per provider and retries 429/503 using Retry-After. */
export async function fetchHonoringRateLimit(
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let last: Response | null = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await waitForProvider(provider);
    const res = await fetch(url, init);
    if (res.status !== 429 && res.status !== 503) return res;
    const wait = retryAfterMs(res, attempt);
    pauseProvider(provider, wait);
    last = res;
    await res.arrayBuffer().catch(() => undefined);
    if (attempt === MAX_RETRIES) {
      pauseProvider(provider, GIVE_UP_PAUSE_MS);
      break;
    }
  }
  return last!;
}
