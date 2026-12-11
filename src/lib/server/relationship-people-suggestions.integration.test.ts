// @vitest-environment node
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createLocalSupabaseClient } from "./local-db/client";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";

const local = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => local.db }));

import { addSuggestedPeople, dismissSuggestedPeople, listPeopleSuggestions } from "./relationship-people-suggestions";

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
  const saved = result.relationships.find(contact => contact.email === "tang@uni.example");
  expect(saved).toMatchObject({ label: "Tang Wei", entityType: "person", status: "active" });
  expect((await listPeopleSuggestions(user)).map(person => person.email)).toEqual(["ana@x.example"]);
  // Adding the same person again does nothing.
  expect((await addSuggestedPeople(user, [{ email: "tang@uni.example" }])).added).toBe(0);
});

it("never suggests a dismissed person again", async () => {
  await dismissSuggestedPeople(user, ["Ana@X.example", "not-an-address"]);
  await dismissSuggestedPeople(user, ["ana@x.example"]);
  expect(await listPeopleSuggestions(user)).toEqual([]);
});
