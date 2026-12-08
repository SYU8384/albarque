// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL_USER_EMAIL, LOCAL_USER_ID } from "@/lib/local-user";
import { openLocalDatabase, type LocalDatabase } from "./database";
import { createLocalSupabaseClient, LOCAL_USER_TOKEN } from "./client";

// Local mode must never reach the hosted cookie session.
vi.mock("next/headers", () => ({
  cookies: () => {
    throw new Error("Local mode read the hosted session cookies.");
  }
}));

const OTHER_USER_ID = "00000000-0000-4000-8000-0000000000bb";

let database: LocalDatabase;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  store.__albarqueLocalDatabase = Promise.resolve(database);
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
});

describe("local user", () => {
  it("exists as soon as the database opens", async () => {
    const { rows } = await database.pg.query<{ email: string }>("select email from auth.users where id = $1", [LOCAL_USER_ID]);
    expect(rows).toEqual([{ email: LOCAL_USER_EMAIL }]);
  });

  it("is the signed-in user on every request, with or without a token", async () => {
    const { requireAuthenticatedUser } = await import("../supabase-server");
    expect((await requireAuthenticatedUser()).id).toBe(LOCAL_USER_ID);
    const request = new Request("http://localhost/api/x", { headers: { Authorization: "Bearer something-else" } });
    expect((await requireAuthenticatedUser(request, { localCheck: true })).id).toBe(LOCAL_USER_ID);
  });

  it("gives the server client the local user's rows only, under row-level security", async () => {
    await database.pg.query("insert into auth.users(id, email) values ($1, 'other@example.test') on conflict do nothing", [OTHER_USER_ID]);
    const admin = createLocalSupabaseClient("service_role", async () => database);
    const seeded = await admin.from("profiles").upsert([
      { user_id: LOCAL_USER_ID, display_name: "Local" },
      { user_id: OTHER_USER_ID, display_name: "Other" }
    ]);
    expect(seeded.error).toBeNull();

    const { createSupabaseServerClient } = await import("../supabase-server");
    const server = await createSupabaseServerClient();
    const visible = await server.from("profiles").select("user_id,display_name");
    expect(visible.error).toBeNull();
    expect(visible.data).toEqual([{ user_id: LOCAL_USER_ID, display_name: "Local" }]);

    const blocked = await server.from("profiles").update({ display_name: "Changed" }).eq("user_id", OTHER_USER_ID).select("user_id");
    expect(blocked.data).toEqual([]);
    const other = await admin.from("profiles").select("display_name").eq("user_id", OTHER_USER_ID).single();
    expect(other.data).toEqual({ display_name: "Other" });
  });

  it("answers getUser with the local user", async () => {
    const client = createLocalSupabaseClient("user", async () => database);
    const { data, error } = await client.auth.getUser(LOCAL_USER_TOKEN);
    expect(error).toBeNull();
    expect(data.user?.id).toBe(LOCAL_USER_ID);
  });

  it("creates the data folder on first launch and keeps data across restarts", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "albarque-db-"));
    const dataDir = path.join(root, "nested", "database");
    try {
      const first = await openLocalDatabase({ dataDir, migrationsDir: path.join(process.cwd(), "db/migrations") });
      await first.pg.query("insert into public.profiles(user_id, display_name) values ($1, 'Kept')", [LOCAL_USER_ID]);
      await first.close();
      const second = await openLocalDatabase({ dataDir, migrationsDir: path.join(process.cwd(), "db/migrations") });
      const { rows } = await second.pg.query<{ display_name: string; migrations: number }>(
        "select display_name, (select count(*) from albarque_meta.migrations)::int as migrations from public.profiles where user_id = $1",
        [LOCAL_USER_ID]
      );
      await second.close();
      expect(rows).toEqual([{ display_name: "Kept", migrations: 15 }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("erases the local user's data and leaves a fresh user behind", async () => {
    const admin = createLocalSupabaseClient("service_role", async () => database);
    expect((await admin.auth.admin.deleteUser(OTHER_USER_ID)).error).not.toBeNull();

    const { error } = await admin.auth.admin.deleteUser(LOCAL_USER_ID);
    expect(error).toBeNull();
    const { rows } = await database.pg.query<{ users: number; profiles: number; others: number }>(`
      select (select count(*) from auth.users where id = $1)::int as users,
             (select count(*) from public.profiles where user_id = $1)::int as profiles,
             (select count(*) from public.profiles where user_id = $2)::int as others`, [LOCAL_USER_ID, OTHER_USER_ID]);
    expect(rows[0]).toEqual({ users: 1, profiles: 0, others: 1 });
  });
});
