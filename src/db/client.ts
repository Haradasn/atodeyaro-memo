import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/** Driver-agnostic Drizzle Postgres database (Neon in production, PGlite in dev/test). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle");

/** Fresh in-memory PGlite with all migrations applied. */
export async function createTestDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Db;
}

// Held on globalThis so `next dev` hot reloads keep ONE in-process database.
const g = globalThis as { __memoDb?: Promise<Db>; __memoDbOverride?: Db | null };

/** Inject a database for tests (pass null to clear). */
export function setDbForTests(db: Db | null): void {
  g.__memoDbOverride = db;
}

async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL ?? "";
  if (url.startsWith("pglite:") && process.env.VERCEL) {
    throw new Error("DATABASE_URL must be a real Postgres URL on Vercel (pglite: loses every memo)");
  }
  if (url.startsWith("pglite:") || process.env.NODE_ENV === "test") return createTestDb();
  if (!url) throw new Error("DATABASE_URL is not set");
  const { neon } = await import("@neondatabase/serverless");
  const { drizzle } = await import("drizzle-orm/neon-http");
  return drizzle(neon(url), { schema }) as unknown as Db;
}

/** The app database. Async because PGlite needs its migrations applied first. */
export function getDb(): Promise<Db> {
  if (g.__memoDbOverride) return Promise.resolve(g.__memoDbOverride);
  g.__memoDb ??= createDb();
  return g.__memoDb;
}
