import { DESKTOP_PORT, isDesktopApp } from "./runtime";

function required(name: string, optional = false): string {
  const value = process.env[name];
  if (!value && !optional) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value ?? "";
}

function desktopPort(): string {
  return process.env.PORT || String(DESKTOP_PORT);
}

export function getAppUrl(): string {
  const explicit = process.env.APP_URL?.trim().replace(/\/$/, "");
  if (explicit) return explicit;
  if (isDesktopApp()) return `http://127.0.0.1:${desktopPort()}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

export function getSpotifyRedirectUri(): string {
  return `${getAppUrl()}/api/auth/spotify/callback`;
}

/** Tidal often rejects 127.0.0.1 and wants the hostname localhost. */
export function getTidalRedirectUri(): string {
  const override = process.env.TIDAL_REDIRECT_URI?.trim();
  if (override) return override;
  if (isDesktopApp()) return `http://localhost:${desktopPort()}/api/auth/tidal/callback`;
  return `${getAppUrl()}/api/auth/tidal/callback`;
}

export const env = {
  get appPin() {
    return required("APP_PIN");
  },
  get sessionSecret() {
    return process.env.SESSION_SECRET || required("TOKEN_ENCRYPTION_KEY");
  },
  get tokenEncryptionKey() {
    return required("TOKEN_ENCRYPTION_KEY");
  },
  get cronSecret() {
    return process.env.CRON_SECRET || "";
  },
  get databaseUrl() {
    return process.env.DATABASE_URL || "";
  },
  get spotifyClientId() {
    return process.env.SPOTIFY_CLIENT_ID || "";
  },
  get spotifyClientSecret() {
    return process.env.SPOTIFY_CLIENT_SECRET || "";
  },
  get tidalClientId() {
    return process.env.TIDAL_CLIENT_ID || "";
  },
  get tidalClientSecret() {
    return process.env.TIDAL_CLIENT_SECRET || "";
  },
};
