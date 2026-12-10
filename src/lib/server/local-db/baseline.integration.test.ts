// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLocalDatabase, type LocalDatabase } from "./database";
import { createLocalFetch, LOCAL_SERVICE_ROLE_KEY, LOCAL_SUPABASE_URL } from "./client";
import { parseSelect } from "./postgrest/parse";
import { buildSelect, newContext } from "./postgrest/sql";
import type { SchemaCache } from "./postgrest/schema-cache";

const SRC = path.join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Tables, functions and embedded selects named by the application code. */
function collectDatabaseReferences() {
  const tables = new Set<string>();
  const functions = new Set<string>();
  const embeds: { file: string; table: string; select: string }[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.from\("([a-z_0-9]+)"\)/g)) tables.add(m[1]);
    for (const m of text.matchAll(/\.rpc\("([a-z_0-9]+)"/g)) functions.add(m[1]);
    for (const m of text.matchAll(/\.from\("([a-z_0-9]+)"\)\s*\.select\("([^"]*\([^"]*)"/g)) {
      embeds.push({ file: path.relative(process.cwd(), file), table: m[1], select: m[2].replace(/\s+/g, "") });
    }
  }
  // Storage buckets use .from("bucket") on the storage client, not tables.
  for (const bucket of ["email-attachments", "product-feedback", "relationship-avatars", "knowledge-files", "extension-media"]) tables.delete(bucket);
  return { tables, functions, embeds };
}

let database: LocalDatabase;
let cache: SchemaCache;

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  cache = await database.schemaCache();
}, 120_000);

afterAll(async () => {
  await database?.close();
});

describe("local database baseline", () => {
  it("creates the full schema and seed", async () => {
    const { rows } = await database.pg.query<{ tables: number; functions: number; buckets: number; migrations: number }>(`
      select (select count(*) from pg_tables where schemaname = 'public')::int as tables,
             (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public')::int as functions,
             (select count(*) from storage.buckets)::int as buckets,
             (select count(*) from albarque_meta.migrations)::int as migrations`);
    expect(rows[0]).toEqual({ tables: 247, functions: 470, buckets: 5, migrations: 30 });
  });

  it("keeps contacts up to date: the hosted pause switch is on", async () => {
    const { rows } = await database.pg.query("select enabled, reviews_enabled from public.contact_reconciliation_control");
    expect(rows).toEqual([{ enabled: true, reviews_enabled: true }]);
  });

  it("lets the leftover triage runtime row name any model", async () => {
    await expect(database.pg.query("update public.email_triage_runtime_settings set model = 'openai/gpt-5-mini', concurrency = 10")).resolves.toBeDefined();
  });

  it("knows every table and function the app uses", () => {
    const refs = collectDatabaseReferences();
    const missingTables = [...refs.tables].filter((t) => !cache.relations.has(t)).sort();
    const missingFunctions = [...refs.functions].filter((f) => !cache.functions.has(f)).sort();
    expect(missingTables).toEqual([]);
    expect(missingFunctions).toEqual([]);
  });

  it("resolves every embedded select the app uses", () => {
    const failures: string[] = [];
    for (const embed of collectDatabaseReferences().embeds) {
      try {
        buildSelect(newContext(cache, new Map()), { fromSql: `"${embed.table}"`, alias: "_t0", relation: embed.table, items: parseSelect(embed.select), path: "" });
      } catch (error) {
        failures.push(`${embed.file}: ${embed.table} ${embed.select}: ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps new functions private to service_role by default", async () => {
    const { rows } = await database.pg.query<{ grantee: string }>(`
      select coalesce(r.rolname, 'PUBLIC') as grantee
        from pg_default_acl d
        join pg_namespace n on n.oid = d.defaclnamespace
        cross join lateral aclexplode(d.defaclacl) a
        left join pg_roles r on r.oid = a.grantee
       where n.nspname = 'public' and d.defaclobjtype = 'f'`);
    expect(rows.map((r) => r.grantee).sort()).toEqual(["service_role"]);
  });

  it("keeps wrapped user data keys away from browser roles", async () => {
    const { rows } = await database.pg.query<{ rls: boolean; anon: boolean; authenticated: boolean }>(`
      select c.relrowsecurity as rls,
             has_table_privilege('anon', 'public.user_data_keys', 'select,insert,update,delete') as anon,
             has_table_privilege('authenticated', 'public.user_data_keys', 'select,insert,update,delete') as authenticated
        from pg_class c where c.oid = 'public.user_data_keys'::regclass`);
    expect(rows[0]).toEqual({ rls: true, anon: false, authenticated: false });
  });

  it("allows one active Opportunity Scout run per user", async () => {
    const { rows } = await database.pg.query<{ def: string }>(
      `select pg_get_indexdef('public.outreach_research_runs_one_active_per_user_idx'::regclass) as def`
    );
    expect(rows[0].def).toMatch(/UNIQUE INDEX/);
    expect(rows[0].def).toMatch(/status = ANY \(ARRAY\['queued'::text, 'running'::text, 'cancel_requested'::text\]\)/);
  });

  it("serves a real table and function through supabase-js", async () => {
    const admin = createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: createLocalFetch(async () => database) }
    });
    const userId = "00000000-0000-4000-8000-0000000000aa";
    await database.pg.query("insert into auth.users(id, email) values ($1, 'owner@example.test')", [userId]);
    const profile = await admin.from("profiles").upsert({ user_id: userId, display_name: "Owner" }).select("user_id,display_name").single();
    expect(profile.error).toBeNull();
    expect(profile.data).toEqual({ user_id: userId, display_name: "Owner" });
    const buckets = await admin.from("email_triage_worker_profiles").select("id", { count: "exact", head: true });
    expect(buckets.count).toBe(2);
  });

  it("gives the server admin client the local database when ALBARQUE_DATABASE=local", async () => {
    const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };
    const saved = { mode: process.env.ALBARQUE_DATABASE, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
    process.env.ALBARQUE_DATABASE = "local";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    store.__albarqueLocalDatabase = Promise.resolve(database);
    try {
      const { createSupabaseAdmin } = await import("../supabase-admin");
      const result = await createSupabaseAdmin().from("email_triage_runtime_settings").select("*", { count: "exact", head: true });
      expect(result.error).toBeNull();
      expect(result.count).toBe(1);
    } finally {
      store.__albarqueLocalDatabase = undefined;
      for (const [name, value] of [["ALBARQUE_DATABASE", saved.mode], ["SUPABASE_URL", saved.url], ["SUPABASE_SERVICE_ROLE_KEY", saved.key]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
