import { neon } from "@neondatabase/serverless";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import { ensureDir, getMigrationsDir, getPgliteDir } from "../paths";
import * as schema from "./schema";

type AppDb =
  | ReturnType<typeof drizzleNeon<typeof schema>>
  | import("drizzle-orm/pglite").PgliteDatabase<typeof schema>;

const g = globalThis as typeof globalThis & {
  __playlistSyncDb?: AppDb;
  __playlistSyncDbInit?: Promise<AppDb>;
};

async function initPglite(): Promise<AppDb> {
  const [{ PGlite }, { drizzle: drizzlePglite }, { migrate }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("drizzle-orm/pglite"),
    import("drizzle-orm/pglite/migrator"),
  ]);
  const dataDir = ensureDir(getPgliteDir());
  const client = new PGlite({ dataDir, relaxedDurability: true });
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await migrate(db, { migrationsFolder: getMigrationsDir() });
  return db;
}

async function initNeon(url: string): Promise<AppDb> {
  const sql = neon(url);
  return drizzleNeon(sql, { schema });
}

export async function getDb(): Promise<AppDb> {
  if (g.__playlistSyncDb) return g.__playlistSyncDb;
  if (!g.__playlistSyncDbInit) {
    const url = process.env.DATABASE_URL?.trim();
    g.__playlistSyncDbInit = (url ? initNeon(url) : initPglite())
      .then((db) => {
        g.__playlistSyncDb = db;
        return db;
      })
      .catch((err) => {
        g.__playlistSyncDbInit = undefined;
        throw err;
      });
  }
  return g.__playlistSyncDbInit;
}

export type Database = AppDb;
export { schema };
