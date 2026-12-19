import { createHmac, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { cookies } from "next/headers";
import { isAppPinDisabled } from "./auth-mode";
import { env } from "./env";
import { ensureDir, getDataDir } from "./paths";
import { cookieSecure, isDesktopApp } from "./runtime";

const COOKIE_NAME = "ms_session";
const OAUTH_COOKIE = "ms_oauth";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function sign(value: string): string {
  const sig = createHmac("sha256", env.sessionSecret).update(value).digest("base64url");
  return `${value}.${sig}`;
}

function verify(signed: string): string | null {
  const i = signed.lastIndexOf(".");
  if (i < 0) return null;
  const value = signed.slice(0, i);
  const sig = signed.slice(i + 1);
  const expected = createHmac("sha256", env.sessionSecret).update(value).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return value;
  } catch {
    return null;
  }
}

export async function isAuthenticated(): Promise<boolean> {
  if (isAppPinDisabled()) return true;
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw) return false;
  const value = verify(raw);
  return value === "ok";
}

export async function setSessionCookie() {
  const jar = await cookies();
  jar.set(COOKIE_NAME, sign("ok"), {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(COOKIE_NAME);
}

export type OAuthState = {
  provider: "spotify" | "spotify_2" | "tidal";
  state: string;
  codeVerifier?: string;
};

function oauthStatePath(): string {
  return path.join(ensureDir(getDataDir()), "oauth-state.json");
}

function writeDesktopOAuthState(data: OAuthState) {
  fs.writeFileSync(
    oauthStatePath(),
    JSON.stringify({ ...data, expiresAt: Date.now() + 600_000 }),
    "utf8",
  );
}

function takeDesktopOAuthState(): OAuthState | null {
  const file = oauthStatePath();
  try {
    const raw = fs.readFileSync(file, "utf8");
    fs.unlinkSync(file);
    const parsed = JSON.parse(raw) as OAuthState & { expiresAt?: number };
    if (parsed.expiresAt && parsed.expiresAt < Date.now()) return null;
    return { provider: parsed.provider, state: parsed.state, codeVerifier: parsed.codeVerifier };
  } catch {
    return null;
  }
}

export async function setOAuthState(data: OAuthState) {
  if (isDesktopApp()) writeDesktopOAuthState(data);
  const jar = await cookies();
  jar.set(OAUTH_COOKIE, sign(JSON.stringify(data)), {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
}

export async function consumeOAuthState(): Promise<OAuthState | null> {
  const jar = await cookies();
  const raw = jar.get(OAUTH_COOKIE)?.value;
  jar.delete(OAUTH_COOKIE);
  if (raw) {
    const value = verify(raw);
    if (value) {
      try {
        return JSON.parse(value) as OAuthState;
      } catch {
        // fall through to desktop file
      }
    }
  }
  if (isDesktopApp()) return takeDesktopOAuthState();
  return null;
}

export function verifyPin(pin: string): boolean {
  const expected = env.appPin;
  const a = Buffer.from(pin);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
