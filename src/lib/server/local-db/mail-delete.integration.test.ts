// @vitest-environment node
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createLocalSupabaseClient } from "./client";
import { openLocalDatabase, type LocalDatabase } from "./database";

const m = vi.hoisted(() => ({ action: vi.fn(), busy: false }));
vi.mock("../mail-accounts", async (original) => {
  const actual = await original<typeof import("../mail-accounts")>();
  return {
    ...actual,
    requireMailAccounts: vi.fn(),
    loadMailAccount: vi.fn(async () => ({ id: account, user_id: user, provider: "imap", transport: "imap_smtp", sync_actions: true, enabled: true })),
    claimMailAccount: vi.fn(async () => {
      if (m.busy) throw new actual.MailAccountError("busy", 409, 1000, "MAIL_ACCOUNT_LEASE_UNAVAILABLE");
      return { account: { id: account, user_id: user, provider: "imap", transport: "imap_smtp" }, leaseId: "lease" };
    }),
    releaseMailAccount: vi.fn(),
  };
});
vi.mock("../mail-adapters", () => ({ createMailAdapter: vi.fn(async () => ({ action: m.action, close: vi.fn() })) }));
vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

import { deleteMailForever } from "../mail-delete";

const user = "00000000-0000-4000-8000-0000000000d1";
const account = "00000000-0000-4000-8000-0000000000d2";
const trashFolder = "00000000-0000-4000-8000-0000000000d3";
let database: LocalDatabase;
let db: ReturnType<typeof createLocalSupabaseClient>;

async function message(suffix: string, disposition: string) {
  const id = `00000000-0000-4000-8000-0000000000${suffix}`;
  await database.pg.query(
    `insert into public.email_messages(id, user_id, account_id, route_key, resend_email_id, sender, subject, message_id, received_at, triage_disposition)
     values ($1::uuid, $2, $3, 'route', $1, 'Ana <ana@example.com>', 'Hello', $4, now(), $5)`,
    [id, user, account, `<${suffix}@example.com>`, disposition]);
  await database.pg.query(
    `insert into public.email_provider_messages(user_id, account_id, folder_id, provider_id, message_id) values ($1, $2, $3, $4, $5)`,
    [user, account, trashFolder, `uid-${suffix}`, id]);
  await database.pg.query(
    `insert into public.email_attachments(user_id, message_id, filename, storage_path) values ($1, $2, 'a.pdf', $3)`,
    [user, id, `${user}/${suffix}/a.pdf`]);
  return id;
}
const count = async (sql: string) => Number((await database.pg.query<{ n: string }>(sql)).rows[0]!.n);

beforeAll(async () => {
  process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL = "true";
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  db = createLocalSupabaseClient("service_role", async () => database);
  await database.pg.query("insert into auth.users(id, email) values ($1, 'delete@example.test')", [user]);
  await database.pg.query(`insert into public.email_accounts(id, user_id, provider, transport, email) values ($1, $2, 'imap', 'imap_smtp', 'me@example.com')`, [account, user]);
  await database.pg.query(`insert into public.email_account_folders(id, user_id, account_id, provider_id, name, role) values ($1, $2, $3, 'Trash', 'Trash', 'trash')`, [trashFolder, user, account]);
}, 120_000);

afterAll(async () => {
  delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
  await database?.close();
});

it("deletes mail in Trash here and in the mailbox, and leaves other mail alone", async () => {
  const trashed = await message("e1", "trash");
  const kept = await message("e2", "archived");
  m.action.mockResolvedValue(undefined);
  await expect(deleteMailForever(user, { messageIds: [trashed, kept] }, db as never)).resolves.toEqual({ deleted: 1, skipped: 1 });
  expect(m.action).toHaveBeenCalledWith({ id: "Trash", name: "Trash", role: "trash" }, "uid-e1", "delete", { removed: false, messageIdHeader: "<e1@example.com>" });
  expect(await count(`select count(*) n from public.email_messages where id = '${trashed}'`)).toBe(0);
  expect(await count(`select count(*) n from public.email_attachments where message_id = '${trashed}'`)).toBe(0);
  expect(await count(`select count(*) n from public.email_messages where id = '${kept}'`)).toBe(1);
});

it("queues the mailbox deletion with the mailbox's own ids when the account is busy", async () => {
  const trashed = await message("e3", "trash");
  m.busy = true;
  m.action.mockClear();
  await expect(deleteMailForever(user, { emptyTrash: true }, db as never)).resolves.toEqual({ deleted: 1, skipped: 0 });
  expect(m.action).not.toHaveBeenCalled();
  const { rows } = await database.pg.query("select message_id, action, provider_id, provider_folder, message_header from public.email_mailbox_actions");
  expect(rows).toEqual([{ message_id: null, action: "delete", provider_id: "uid-e3", provider_folder: "Trash", message_header: "<e3@example.com>" }]);
  expect(await count(`select count(*) n from public.email_messages where id = '${trashed}'`)).toBe(0);
  m.busy = false;
});
