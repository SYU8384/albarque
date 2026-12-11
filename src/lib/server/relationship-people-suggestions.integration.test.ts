// @vitest-environment node
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createLocalSupabaseClient } from "./local-db/client";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";

const local = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => local.db }));

import { addSuggestedPeople, dismissSuggestedPeople, listPeopleSuggestions, undoAddedPeople } from "./relationship-people-suggestions";

// Relationships stayed empty after a month of mail: only an AI suggestion on to-do mail could add
// a person. The people the owner writes to are now offered from stored mail, with or without AI.
const user = "00000000-0000-4000-8000-0000000000f1";
const account = "00000000-0000-4000-8000-0000000000f2";
let database: LocalDatabase;
let n = 0;

async function mail(direction: "incoming" | "outgoing", sender: string, recipients: string[], extra: { listUnsubscribe?: string } = {}) {
  n += 1;
  await database.pg.query(
    `insert into public.email_messages(user_id, account_id, route_key, resend_email_id, sender, recipients, subject, message_id, received_at, direction, list_unsubscribe)
     values ($1, $2, 'route', $3, $4, $5, 'Hello', $6, now() - ($7 || ' hours')::interval, $8, $9)`,
    [user, account, `r${n}`, sender, recipients, `<m${n}@example.com>`, String(n), direction, extra.listUnsubscribe ?? null]);
}

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  local.db = createLocalSupabaseClient("service_role", async () => database);
  await database.pg.query("insert into auth.users(id, email) values ($1, 'people@example.test')", [user]);
  await database.pg.query(`insert into public.email_accounts(id, user_id, provider, transport, email) values ($1, $2, 'gmail', 'gmail_api', 'me@example.com')`, [account, user]);
  await mail("outgoing", "Me <me@example.com>", ["Tang Wei <tang@uni.example>"]);
  await mail("incoming", "Tang Wei <tang@uni.example>", ["me@example.com"]);
  await mail("outgoing", "Me <me@example.com>", ["Ana Ruiz <ana@x.example>"]);
  await mail("incoming", "Ana Ruiz <ana@x.example>", ["me@example.com"]);
  await mail("outgoing", "Me <me@example.com>", ["deals@shop.example"]);
  await mail("incoming", "Shop <deals@shop.example>", ["me@example.com"], { listUnsubscribe: "<https://shop.example/u>" });
  await mail("incoming", "Bo <bo@x.example>", ["me@example.com"]);
}, 120_000);

afterAll(async () => { await database?.close(); });

it("offers the people the owner writes to and who write back, not shops or strangers", async () => {
  const people = await listPeopleSuggestions(user);
  expect(people.map(person => [person.email, person.name, person.sent, person.received])).toEqual([
    ["tang@uni.example", "Tang Wei", 1, 1],
    ["ana@x.example", "Ana Ruiz", 1, 1],
  ]);
});

it("saves ticked people as Relationships and stops suggesting them", async () => {
  const result = await addSuggestedPeople(user, [{ email: "TANG@uni.example", name: " Tang  Wei " }]);
  expect(result.added).toBe(1);
  expect(result.contacts).toHaveLength(1);
  expect(result.contacts[0]).toMatchObject({ label: "Tang Wei", email: "tang@uni.example", entityType: "person", status: "active" });
  expect(result.undoToken).toBeTruthy();
  expect((await listPeopleSuggestions(user)).map(person => person.email)).toEqual(["ana@x.example"]);
  // Adding the same person again does nothing.
  expect((await addSuggestedPeople(user, [{ email: "tang@uni.example" }])).added).toBe(0);
});

it("takes an add back, and the person is suggested again", async () => {
  const result = await addSuggestedPeople(user, [{ email: "ana@x.example", name: "Ana Ruiz" }]);
  expect(result.added).toBe(1);
  expect((await listPeopleSuggestions(user)).map(person => person.email)).toEqual([]);
  await expect(undoAddedPeople(user, result.undoToken!)).resolves.toMatchObject({ undone: true });
  expect((await listPeopleSuggestions(user)).map(person => person.email)).toEqual(["ana@x.example"]);
});

it("keeps people the owner changed after adding them, instead of undoing the add", async () => {
  const result = await addSuggestedPeople(user, [{ email: "ana@x.example", name: "Ana Ruiz" }]);
  const id = result.contacts[0]!.id;
  await database.pg.query("update public.workspace_contacts set notes = 'Met in Lisbon', updated_at = clock_timestamp() where id = $1", [id]);
  await expect(undoAddedPeople(user, result.undoToken!)).resolves.toEqual({ undone: false, reason: "changed" });
  expect((await database.pg.query("select 1 from public.workspace_contacts where id = $1", [id])).rows).toHaveLength(1);
  await database.pg.query("delete from public.workspace_contacts where id = $1", [id]);
});

it("keeps a person who got a task, a chosen photo or matched mail after the add", async () => {
  for (const change of [
    (id: string) => database.pg.query("insert into public.workspace_tasks(user_id, title, contact_id) values ($1, 'Call Ana', $2)", [user, id]),
    (id: string) => database.pg.query("update public.workspace_contacts set avatar_mode = 'initials' where id = $1", [id]),
    (id: string) => database.pg.query("update public.workspace_contacts set avatar_manual_path = 'u/c/manual.png' where id = $1", [id]),
    (id: string) => database.pg.query(
      `insert into public.workspace_object_source_refs(user_id, object_type, object_id, email_message_id, relation)
       select $1, 'relationship', $2, id, 'evidence' from public.email_messages where user_id = $1 limit 1`, [user, id]),
  ]) {
    const result = await addSuggestedPeople(user, [{ email: "ana@x.example", name: "Ana Ruiz" }]);
    const id = result.contacts[0]!.id;
    await change(id);
    await expect(undoAddedPeople(user, result.undoToken!)).resolves.toEqual({ undone: false, reason: "changed" });
    await database.pg.query("delete from public.workspace_tasks where contact_id = $1", [id]);
    await database.pg.query("delete from public.workspace_object_source_refs where object_id = $1", [id]);
    await database.pg.query("delete from public.workspace_contacts where id = $1", [id]);
  }
});

it("reports an add that was already undone", async () => {
  const result = await addSuggestedPeople(user, [{ email: "ana@x.example", name: "Ana Ruiz" }]);
  await expect(undoAddedPeople(user, result.undoToken!)).resolves.toEqual({ undone: true });
  await expect(undoAddedPeople(user, result.undoToken!)).resolves.toEqual({ undone: false, reason: "already_undone" });
});

it("hands back a person whose name matches a saved person with no address, and saves the rest", async () => {
  await database.pg.query("insert into public.workspace_contacts(user_id, label, kind, status) values ($1, 'Dr. Ana Ruiz', 'other', 'active')", [user]);
  await mail("outgoing", "Me <me@example.com>", ["Lee <o'lee@x.example>"]);
  await mail("incoming", "Lee <o'lee@x.example>", ["me@example.com"]);
  const result = await addSuggestedPeople(user, [{ email: "ana@x.example", name: "Ana Ruiz" }, { email: "o'lee@x.example", name: "Lee" }]);
  expect(result.nameMatches).toEqual([expect.objectContaining({ email: "ana@x.example", contactLabel: "Dr. Ana Ruiz" })]);
  expect(result.contacts.map(contact => contact.email)).toEqual(["o'lee@x.example"]);
  await database.pg.query("delete from public.workspace_contacts where user_id = $1 and label = 'Dr. Ana Ruiz'", [user]);
});

it("never suggests a dismissed person again", async () => {
  await dismissSuggestedPeople(user, ["Ana@X.example", "not-an-address"]);
  await dismissSuggestedPeople(user, ["ana@x.example"]);
  expect(await listPeopleSuggestions(user)).toEqual([]);
});
