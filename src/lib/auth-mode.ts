import { isDesktopApp } from "./runtime";

/** When true, app PIN gate is off (desktop, or Vercel Deployment Protection). */
export function isAppPinDisabled(): boolean {
  if (isDesktopApp()) return true;
  const flag = (process.env.DISABLE_APP_PIN || "").toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}
