import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;
/** A transaction handle; functions that take `exec` run inside the caller's transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

const globalForDb = globalThis as unknown as { __aarambhDb?: Db };

/** Lets tests run the real queries against an in-memory Postgres (PGlite). */
export function setDbForTests(db: unknown) {
  globalForDb.__aarambhDb = db as Db;
}

export function getDb(): Db {
  if (globalForDb.__aarambhDb) return globalForDb.__aarambhDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // prepare:false is required for Supabase's transaction pooler (pgbouncer)
  const client = postgres(url, { prepare: false, max: Number(process.env.DB_POOL_MAX ?? 10) });
  const db = drizzle(client, { schema });
  globalForDb.__aarambhDb = db;
  return db;
}

export { schema };
