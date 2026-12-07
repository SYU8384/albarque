// @vitest-environment node
import { mkdtemp, copyFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLocalDatabase, type LocalDatabase } from "../database";
import { createLocalFetch, LOCAL_SERVICE_ROLE_KEY, LOCAL_SUPABASE_URL, localRoleToken } from "../client";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

// A small schema that exercises the PostgREST features the app uses.
const FIXTURE = `
insert into auth.users(id, email) values ('${OWNER}', 'owner@example.test'), ('${OTHER}', 'other@example.test');

create table public.authors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  name text not null unique,
  tags text[] not null default '{}',
  profile jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table public.books (
  id serial primary key,
  author_id uuid not null references public.authors(id) on delete cascade,
  editor_id uuid references public.authors(id),
  title text not null,
  pages int,
  published boolean not null default false
);
create table public.notes (
  id serial primary key,
  user_id uuid not null default auth.uid() references auth.users(id),
  body text not null
);
alter table public.notes enable row level security;
create policy own_notes on public.notes for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create function public.author_count() returns int language sql stable as $$ select count(*)::int from public.authors $$;
create function public.books_by(p_author uuid, p_min_pages int default 0) returns setof public.books
  language sql stable as $$ select * from public.books where author_id = p_author and coalesce(pages, 0) >= p_min_pages order by id $$;
create function public.author_card(p_name text) returns table(name text, book_count int)
  language sql stable as $$ select a.name, (select count(*)::int from public.books b where b.author_id = a.id) from public.authors a where a.name = p_name $$;
create function public.touch(p_id int) returns void language plpgsql as $$ begin update public.books set pages = coalesce(pages, 0) + 1 where id = p_id; end $$;
create function public.whoami() returns uuid language sql stable as $$ select auth.uid() $$;
create function public.fail_with(p_message text) returns void language plpgsql as $$ begin raise exception '%', p_message using errcode = 'P0001'; end $$;
create function public.sum_ids(p_ids int[]) returns int language sql stable as $$ select coalesce(sum(x), 0)::int from unnest(p_ids) x $$;
create function public.echo_json(p_payload jsonb) returns jsonb language sql stable as $$ select p_payload $$;

-- Supabase-style access: API roles get the objects, row-level security narrows them.
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant execute on all functions in schema public to anon, authenticated, service_role;
`;

let tmp: string;
let database: LocalDatabase;
let admin: SupabaseClient;

function clientFor(token: string) {
  return createClient(LOCAL_SUPABASE_URL, token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createLocalFetch(async () => database) }
  });
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "albarque-postgrest-"));
  await copyFile(path.join(process.cwd(), "db/migrations/0000_supabase_compat.sql"), path.join(tmp, "0000_supabase_compat.sql"));
  await writeFile(path.join(tmp, "0001_fixture.sql"), FIXTURE);
  database = await openLocalDatabase({ migrationsDir: tmp });
  admin = clientFor(LOCAL_SERVICE_ROLE_KEY);
}, 60_000);

afterAll(async () => {
  await database?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

describe("local PostgREST adapter", () => {
  let ada: { id: string };
  let bea: { id: string };

  it("inserts with representation and reads it back", async () => {
    const inserted = await admin
      .from("authors")
      .insert([
        { user_id: OWNER, name: "Ada", tags: ["math", "poetry"], profile: { city: "London", langs: ["en"] } },
        { user_id: OWNER, name: "Bea", tags: ["poetry"] }
      ], { defaultToNull: false })
      .select("id,name,tags,profile");
    expect(inserted.error).toBeNull();
    expect(inserted.status).toBe(201);
    expect(inserted.data).toHaveLength(2);
    expect(inserted.data![0]).toMatchObject({ name: "Ada", tags: ["math", "poetry"], profile: { city: "London" } });
    ada = inserted.data![0];
    bea = inserted.data![1];

    const books = await admin.from("books").insert([
      { author_id: ada.id, title: "Notes", pages: 120, published: true },
      { author_id: ada.id, title: "Sketches", pages: null, editor_id: bea.id },
      { author_id: bea.id, title: "Verses", pages: 80, published: true }
    ], { defaultToNull: false });
    expect(books.error).toBeNull();
    expect(books.data).toBeNull();
    expect(books.status).toBe(201);
  });

  it("returns one row with single() and maybeSingle()", async () => {
    const one = await admin.from("authors").select("name").eq("id", ada.id).single();
    expect(one.data).toEqual({ name: "Ada" });
    const none = await admin.from("authors").select("name").eq("name", "Nobody").maybeSingle();
    expect(none.error).toBeNull();
    expect(none.data).toBeNull();
    const missing = await admin.from("authors").select("name").eq("name", "Nobody").single();
    expect(missing.error?.code).toBe("PGRST116");
    expect(missing.status).toBe(406);
  });

  it("applies filters, ordering and paging", async () => {
    const r = await admin.from("books").select("title").in("title", ["Notes", "Verses", "x,y"]).order("title", { ascending: false });
    expect(r.data).toEqual([{ title: "Verses" }, { title: "Notes" }]);

    const nulls = await admin.from("books").select("title").is("pages", null);
    expect(nulls.data).toEqual([{ title: "Sketches" }]);
    const notNull = await admin.from("books").select("title").not("pages", "is", null).order("title");
    expect(notNull.data!.map((b) => b.title)).toEqual(["Notes", "Verses"]);

    const ors = await admin.from("books").select("title").or("pages.gt.100,and(published.eq.true,title.ilike.*erse*)").order("id");
    expect(ors.data!.map((b) => b.title)).toEqual(["Notes", "Verses"]);

    const notIn = await admin.from("books").select("title").not("title", "in", "(Notes,Verses)");
    expect(notIn.data).toEqual([{ title: "Sketches" }]);

    const paged = await admin.from("books").select("title", { count: "exact" }).order("id").range(1, 1);
    expect(paged.data).toEqual([{ title: "Sketches" }]);
    expect(paged.count).toBe(3);

    const head = await admin.from("books").select("*", { count: "exact", head: true }).eq("published", true);
    expect(head.data).toBeNull();
    expect(head.count).toBe(2);
  });

  it("filters arrays and jsonb, and selects JSON paths and casts", async () => {
    const tagged = await admin.from("authors").select("name").contains("tags", ["math"]);
    expect(tagged.data).toEqual([{ name: "Ada" }]);
    const json = await admin.from("authors").select("name").contains("profile", { city: "London" });
    expect(json.data).toEqual([{ name: "Ada" }]);
    const path = await admin.from("authors").select("name,city:profile->>city,profile->langs,created_at::text").eq("profile->>city", "London").single();
    expect(path.data).toMatchObject({ name: "Ada", city: "London", langs: ["en"] });
    expect(typeof (path.data as { created_at: unknown }).created_at).toBe("string");
    const filtered = await admin.from("authors").select("name").filter("profile->city", "not.is", "null");
    expect(filtered.data).toEqual([{ name: "Ada" }]);
  });

  it("embeds many-to-one, one-to-many, hinted and inner relations", async () => {
    const withAuthor = await admin.from("books").select("title,authors!books_author_id_fkey(name)").eq("title", "Verses").single();
    expect(withAuthor.data).toEqual({ title: "Verses", authors: { name: "Bea" } });

    const aliased = await admin.from("books").select("title,writer:authors!author_id(name),editor:authors!editor_id(name)").eq("title", "Sketches").single();
    expect(aliased.data).toEqual({ title: "Sketches", writer: { name: "Ada" }, editor: { name: "Bea" } });

    const many = await admin.from("authors").select("name,books!books_author_id_fkey(title)").eq("name", "Ada").single();
    expect((many.data as { books: { title: string }[] }).books.map((b) => b.title).sort()).toEqual(["Notes", "Sketches"]);

    const inner = await admin.from("books").select("title,author:authors!books_author_id_fkey!inner(name)").eq("author.name", "Bea");
    expect(inner.data).toEqual([{ title: "Verses", author: { name: "Bea" } }]);

    const ambiguous = await admin.from("books").select("title,authors(name)");
    expect(ambiguous.error?.code).toBe("PGRST201");
  });

  it("upserts with merge and ignore, updates and deletes", async () => {
    const merged = await admin.from("authors").upsert({ user_id: OWNER, name: "Ada", tags: ["logic"] }, { onConflict: "name" }).select("name,tags").single();
    expect(merged.data).toEqual({ name: "Ada", tags: ["logic"] });
    const ignored = await admin.from("authors").upsert({ user_id: OWNER, name: "Ada", tags: ["ignored"] }, { onConflict: "name", ignoreDuplicates: true }).select("name");
    expect(ignored.data).toEqual([]);

    const updated = await admin.from("books").update({ pages: 99 }).eq("title", "Sketches").select("title,pages");
    expect(updated.data).toEqual([{ title: "Sketches", pages: 99 }]);
    const silent = await admin.from("books").update({ published: true }).eq("title", "Sketches");
    expect(silent.error).toBeNull();
    expect(silent.status).toBe(204);

    const deleted = await admin.from("books").delete().eq("title", "Sketches").select("title");
    expect(deleted.data).toEqual([{ title: "Sketches" }]);
    const gone = await admin.from("books").select("id", { count: "exact", head: true }).eq("title", "Sketches");
    expect(gone.count).toBe(0);
  });

  it("calls functions with scalar, set, table and void results", async () => {
    expect((await admin.rpc("author_count")).data).toBe(2);
    const set = await admin.rpc("books_by", { p_author: ada.id });
    expect(set.data!.map((b: { title: string }) => b.title)).toEqual(["Notes"]);
    const filtered = await admin.rpc("books_by", { p_author: bea.id, p_min_pages: 10 }).select("title").eq("published", true).limit(1);
    expect(filtered.data).toEqual([{ title: "Verses" }]);
    const table = await admin.rpc("author_card", { p_name: "Bea" }).single();
    expect(table.data).toEqual({ name: "Bea", book_count: 1 });
    const books = await admin.from("books").select("id").eq("title", "Verses").single();
    const voided = await admin.rpc("touch", { p_id: books.data!.id });
    expect(voided.error).toBeNull();
    expect(voided.data).toBeNull();
    expect((await admin.rpc("sum_ids", { p_ids: [1, 2, 3] })).data).toBe(6);
    expect((await admin.rpc("echo_json", { p_payload: { a: [1, { b: null }] } })).data).toEqual({ a: [1, { b: null }] });
  });

  it("reports database errors the way PostgREST does", async () => {
    const duplicate = await admin.from("authors").insert({ user_id: OWNER, name: "Bea" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.error?.code).toBe("23505");
    const raised = await admin.rpc("fail_with", { p_message: "Nope." });
    expect(raised.status).toBe(400);
    expect(raised.error).toMatchObject({ code: "P0001", message: "Nope." });
    const unknownTable = await admin.from("missing").select("*");
    expect(unknownTable.error?.code).toBe("PGRST205");
    const unknownFunction = await admin.rpc("missing_fn");
    expect(unknownFunction.error?.code).toBe("PGRST202");
    const unknownColumn = await admin.from("books").insert({ nope: 1 });
    expect(unknownColumn.error?.code).toBe("PGRST204");
  });

  it("applies row-level security and auth.uid() for signed-in users", async () => {
    const owner = clientFor(localRoleToken({ role: "authenticated", sub: OWNER }));
    const other = clientFor(localRoleToken({ role: "authenticated", sub: OTHER }));
    expect((await owner.rpc("whoami")).data).toBe(OWNER);
    expect((await owner.from("notes").insert({ body: "mine" })).error).toBeNull();
    expect((await other.from("notes").insert({ body: "theirs" })).error).toBeNull();
    expect((await owner.from("notes").select("body")).data).toEqual([{ body: "mine" }]);
    const forged = await other.from("notes").insert({ body: "forged", user_id: OWNER });
    expect(forged.error?.code).toBe("42501");
    expect((await admin.from("notes").select("body", { count: "exact", head: true })).count).toBe(2);
  });

  it("applies each migration once", async () => {
    const { applyMigrations } = await import("../database");
    expect(await applyMigrations(database.pg, tmp)).toEqual([]);
  });
});
