import fs from "fs";
import path from "path";

export function getDataDir(): string {
  const fromEnv = process.env.PLAYLIST_SYNC_DATA_DIR?.trim();
  if (fromEnv) return fromEnv;
  return path.join(process.cwd(), "data");
}

export function getPgliteDir(): string {
  return path.join(getDataDir(), "pglite");
}

export function getMigrationsDir(): string {
  const fromEnv = process.env.PLAYLIST_SYNC_MIGRATIONS_DIR?.trim();
  if (fromEnv) return fromEnv;
  return path.join(process.cwd(), "drizzle");
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
