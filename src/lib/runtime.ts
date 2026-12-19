import { waitUntil as vercelWaitUntil } from "@vercel/functions";

export const DESKTOP_PORT = 3847;

export function isDesktopApp(): boolean {
  const flag = (process.env.DESKTOP_APP || "").toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

/** Secure cookies only on HTTPS deploys — desktop serves plain HTTP on loopback. */
export function cookieSecure(): boolean {
  if (isDesktopApp()) return false;
  return process.env.NODE_ENV === "production";
}

/**
 * Keep a promise alive after the response is sent.
 * On Vercel this uses waitUntil; locally / in Electron the process stays up.
 */
export function keepAlive(task: Promise<unknown>): void {
  if (process.env.VERCEL) {
    vercelWaitUntil(task);
    return;
  }
  void task.catch((err) => {
    console.error("background task failed", err);
  });
}
