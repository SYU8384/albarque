// @vitest-environment node
import path from "node:path";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openLocalDatabase, type LocalDatabase } from "./database";

// Updates gathered mail only from the hosted service's legacy connector table,
// which the desktop app never fills, so no email ever became an Update.
const user = "00000000-0000-4000-8000-0000000000c1";
const account = "00000000-0000-4000-8000-0000000000c2";
const message = "00000000-0000-4000-8000-0000000000c3";
let database: LocalDatabase;

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  await database.pg.query("insert into auth.users(id, email) values ($1, 'updates@example.test')", [user]);
  await database.pg.query(`insert into public.email_accounts(id, user_id, provider, transport, email) values ($1, $2, 'gmail', 'gmail_api', 'me@example.com')`, [account, user]);
  await database.pg.query(`update public.email_accounts set enabled = true, status = 'connected', ai_enabled = true where id = $1`, [account]);
  await database.pg.query(
    `insert into public.email_messages(id, user_id, account_id, route_key, resend_email_id, sender, subject, text_body, message_id, received_at, direction)
     values ($1::uuid, $2, $3, 'route', $1, 'Ana <ana@example.com>', 'Flight moved', 'Your flight now leaves at 9:40.', '<u1@example.com>', now(), 'incoming')`,
    [message, user, account],
  );
}, 120_000);

afterAll(async () => { await database?.close(); });

it("finds mail from a mailbox connected in Albarque as Updates evidence", async () => {
  const { rows } = await database.pg.query<{ id: string }>(
    "select x->>'id' as id from public.om_search_email_evidence($1, '{}', array[$2::uuid], '{}', 1, true, true) x", [user, message]);
  expect(rows).toEqual([{ id: message }]);
  const updates = await database.pg.query<{ id: string }>("select id from public.om_updates_email_rows($1, true, true, array[$2::uuid])", [user, message]);
  expect(updates.rows).toEqual([{ id: message }]);
});

it("still leaves out a mailbox whose AI is switched off, for automatic work", async () => {
  await database.pg.query("update public.email_accounts set ai_enabled = false where id = $1", [account]);
  const { rows } = await database.pg.query("select x from public.om_search_email_evidence($1, '{}', array[$2::uuid], '{}', 1, true, true) x", [user, message]);
  expect(rows).toEqual([]);
  await database.pg.query("update public.email_accounts set ai_enabled = true where id = $1", [account]);
});

it("knows the person's own connected mailbox when suggesting contacts", async () => {
  const { rows } = await database.pg.query<{ emails: string[] }>("select public.om_memory_contact_owner($1)->'emails' as emails", [user]);
  expect(rows[0].emails).toContain("me@example.com");
});

it("moves the Updates scan time back a week once, so mail the old bug skipped gets a look", async () => {
  await database.pg.query("select public.om_ensure_proactive($1)", [user]);
  await database.pg.query("update public.manager_proactive_settings set watch_after = now() - interval '30 days', connected_scanned_at = now() where user_id = $1", [user]);
  await database.pg.exec(await readFile(path.join(process.cwd(), "db/migrations/0027_updates_catch_up_missed_mail.sql"), "utf8"));
  const { rows } = await database.pg.query<{ days: number }>(
    "select round(extract(epoch from now() - connected_scanned_at) / 86400)::int as days from public.manager_proactive_settings where user_id = $1", [user]);
  expect(rows).toEqual([{ days: 7 }]);
});
