/**
 * The local Albarque database: embedded Postgres (PGlite) in a folder of the user's
 * data directory. Opening it applies any migrations in `db/migrations` that have not
 * run yet, in file-name order.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { LOCAL_USER_EMAIL, LOCAL_USER_ID } from "@/lib/local-user";
import { loadSchemaCache, type SchemaCache } from "./postgrest/schema-cache";
import type { PostgrestDatabase } from "./postgrest/handler";
import type { Queryable } from "./postgrest/types";

export type LocalDatabase = PostgrestDatabase & {
  pg: PGlite;
  /** Re-read tables, keys and functions, e.g. after a migration in a test. */
  reloadSchemaCache(): Promise<SchemaCache>;
  close(): Promise<void>;
};

export type OpenLocalDatabaseOptions = {
  /** Folder for the database files. Omit for an in-memory database (tests). */
  dataDir?: string;
  /** Folder of `NNNN_name.sql` migrations. Defaults to `db/migrations` in the app folder. */
  migrationsDir?: string;
};

export function defaultMigrationsDir() {
  return process.env.ALBARQUE_MIGRATIONS_DIR ?? path.join(process.env.ALBARQUE_APP_DIR || process.cwd(), "db", "migrations");
}

const SESSION_DEFAULTS = "reset all; set search_path to public, extensions;";

export async function applyMigrations(pg: PGlite, migrationsDir: string) {
  await pg.exec(`
    create schema if not exists albarque_meta;
    create table if not exists albarque_meta.migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );
  `);
  const applied = new Set((await pg.query<{ name: string }>("select name from albarque_meta.migrations")).rows.map((r) => r.name));
  const files = (await readdir(migrationsDir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    try {
      await pg.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query("insert into albarque_meta.migrations(name) values ($1)", [file]);
      });
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    } finally {
      // A schema dump sets session options such as an empty search_path; undo them.
      await pg.exec(SESSION_DEFAULTS);
    }
    ran.push(file);
  }
  return ran;
}

export async function openLocalDatabase(options: OpenLocalDatabaseOptions = {}): Promise<LocalDatabase> {
  // PGlite creates its own folder but not missing parents, as on a first launch.
  if (options.dataDir) await mkdir(options.dataDir, { recursive: true });
  const pg = await PGlite.create({
    dataDir: options.dataDir,
    extensions: { pg_trgm, pgcrypto, vector }
  });
  await applyMigrations(pg, options.migrationsDir ?? defaultMigrationsDir());
  await pg.exec(SESSION_DEFAULTS);
  await ensureLocalUser(pg);

  let cache: Promise<SchemaCache> | null = null;
  const database = {
    schemaCache() {
      cache ??= loadSchemaCache(pg as unknown as Queryable);
      return cache;
    },
    reloadSchemaCache() {
      cache = loadSchemaCache(pg as unknown as Queryable);
      return cache;
    },
    transaction<T>(work: (tx: Queryable) => Promise<T>) {
      return pg.transaction((tx) => work(tx as unknown as Queryable));
    },
    async close() {
      await pg.close();
    }
  } as LocalDatabase;
  // Not enumerable: in development React keeps a copy of every value a server
  // component awaits, a few properties deep. Through `pg` that reaches PGlite's
  // WebAssembly memory (hundreds of MB), which React then fails to stream.
  Object.defineProperty(database, "pg", { value: pg, enumerable: false });
  return database;
}

/**
 * Make sure the local user's `auth.users` row exists: almost every table keys
 * on it. Runs on every open, so erasing the account leaves a fresh user behind.
 */
export async function ensureLocalUser(db: Pick<PGlite, "query">) {
  const { rows } = await db.query<{ ok: boolean }>("select to_regclass('auth.users') is not null as ok");
  if (!rows[0]?.ok) return;
  await db.query(
    "insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing",
    [LOCAL_USER_ID, LOCAL_USER_EMAIL]
  );
}

type LocalDatabaseGlobal =typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

/** The database folder inside the user's data directory. */
export function localDatabaseDir(dataDir = process.env.ALBARQUE_DATA_DIR) {
  if (!dataDir) throw new Error("ALBARQUE_DATA_DIR is not set; the local database needs a data folder.");
  return path.join(dataDir, "database");
}

/** One database per process, shared across requests (and across Next.js hot reloads). */
export function getLocalDatabase(): Promise<LocalDatabase> {
  const store = globalThis as LocalDatabaseGlobal;
  store.__albarqueLocalDatabase ??= openLocalDatabase({ dataDir: localDatabaseDir() }).catch((error) => {
    store.__albarqueLocalDatabase = undefined;
    throw error;
  });
  return store.__albarqueLocalDatabase;
}
