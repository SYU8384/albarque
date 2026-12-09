// @vitest-environment node
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalSupabaseClient } from "./client";
import { openLocalDatabase, type LocalDatabase } from "./database";
import { expensesExtension } from "@/lib/extensions/bundled/expenses";
import { nutritionExtension } from "@/lib/extensions/bundled/nutrition";
import { openExtension } from "../extensions/runtime";
import { ExtensionError, getInstall, installExtension, uninstallExtension, updateInstall } from "../extensions/store";
import { backfillExtensionMail, estimateBackfill, matchNewMail } from "../extensions/mail-matcher";

const user = "00000000-0000-4000-8000-0000000000e1";
const other = "00000000-0000-4000-8000-0000000000e2";
let database: LocalDatabase;
let db: ReturnType<typeof createLocalSupabaseClient>;
let mailCount = 0;

async function mail(from: string, subject: string, receivedAt: string, body = "") {
  mailCount += 1;
  const id = `00000000-0000-4000-8000-${String(mailCount).padStart(12, "0")}`;
  await database.pg.query(
    `insert into public.email_messages(id, user_id, route_key, resend_email_id, sender, normalized_from_email, subject, text_body, message_id, received_at)
     values ($1::uuid, $2, 'route', $1, $3, lower($3), $4, $5, $6, $7)`,
    [id, user, from, subject, body, `<m${mailCount}@example.com>`, receivedAt]);
  return id;
}

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  db = createLocalSupabaseClient("service_role", async () => database);
  for (const id of [user, other]) await database.pg.query("insert into auth.users(id, email) values ($1, $2)", [id, `${id.slice(-2)}@example.test`]);
}, 120_000);

afterAll(async () => {
  await database?.close();
});

describe("the permission gate", () => {
  it("opens only an installed, enabled extension, and only for its own user", async () => {
    await expect(openExtension(user, nutritionExtension.id, {}, db as never)).rejects.toMatchObject({ code: "not_installed" });
    await installExtension(user, nutritionExtension, { timeZone: "Europe/Paris", pin: true }, db as never);
    const opened = await openExtension(user, nutritionExtension.id, {}, db as never);
    expect(opened.timeZone).toBe("Europe/Paris");
    await opened.records.insert("body_stats", { date: "2026-12-01", weight_kg: 70 });
    await expect(openExtension(other, nutritionExtension.id, {}, db as never)).rejects.toMatchObject({ code: "not_installed" });
    await updateInstall(user, nutritionExtension.id, { enabled: false }, db as never);
    await expect(openExtension(user, nutritionExtension.id, {}, db as never)).rejects.toMatchObject({ code: "disabled" });
    await updateInstall(user, nutritionExtension.id, { enabled: true }, db as never);
  }, 60_000);

  it("refuses records that don't fit the collection", async () => {
    const opened = await openExtension(user, nutritionExtension.id, {}, db as never);
    const error = await opened.records.insert("body_stats", { date: "2026-12-01", weight_kg: 9000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExtensionError);
    expect((error as ExtensionError).code).toBe("invalid");
  }, 60_000);

  it("keeps data when uninstalled unless asked to delete it", async () => {
    await uninstallExtension(user, nutritionExtension.id, false, db as never);
    expect(await getInstall(user, nutritionExtension.id, db as never)).toBeUndefined();
    await installExtension(user, nutritionExtension, {}, db as never);
    const opened = await openExtension(user, nutritionExtension.id, {}, db as never);
    expect(await opened.records.list("body_stats")).toHaveLength(1);
    await uninstallExtension(user, nutritionExtension.id, true, db as never);
    await installExtension(user, nutritionExtension, {}, db as never);
    expect(await (await openExtension(user, nutritionExtension.id, {}, db as never)).records.list("body_stats")).toHaveLength(0);
  }, 60_000);
});

describe("mail matching", () => {
  const extract = async (_context: unknown, row: { subject: string }) => {
    const amount = Number(/(\d+\.\d\d)/.exec(row.subject)?.[1]);
    return Number.isFinite(amount) ? [{ amount, merchant: "Café", category: "dining", source: "email" }] : [];
  };

  it("starts from now, reads only listed senders, and never reads a message twice", async () => {
    await installExtension(user, expensesExtension, { timeZone: "UTC" }, db as never);
    await mail("alerts@examplebank.com", "Purchase 9.99", "2026-11-01T10:00:00Z");
    let context = await openExtension(user, expensesExtension.id, {}, db as never);
    expect(await context.records.insert("mail_senders", { address: "nonsense" }).catch((e: ExtensionError) => e.code)).toBe("invalid");
    await context.records.insert("mail_senders", { address: "Alerts@ExampleBank.com", label: "Visa" });
    await context.records.insert("mail_senders", { address: "@shop.example" });

    // First run only sets the cursor: installing never reads old mail.
    expect(await matchNewMail(context, { extract, db: db as never, now: new Date("2026-12-01T00:00:00Z") })).toMatchObject({ read: 0 });
    await mail("alerts@examplebank.com", "Purchase 12.50", "2026-12-02T08:00:00Z");
    await mail("orders@shop.example", "Receipt 30.00", "2026-12-02T09:00:00Z");
    await mail("friend@example.com", "Lunch 99.00", "2026-12-02T10:00:00Z");
    context = await openExtension(user, expensesExtension.id, {}, db as never);
    expect(await matchNewMail(context, { extract, db: db as never, now: new Date("2026-12-03T00:00:00Z") })).toMatchObject({ read: 2, imported: 2 });
    const saved = await context.records.list("expenses");
    expect(saved.map((r) => r.data.amount).sort()).toEqual([12.5, 30]);
    expect(saved.every((r) => r.data.date === "2026-12-02" && (r.source as { kind?: string })?.kind === "mail")).toBe(true);

    context = await openExtension(user, expensesExtension.id, {}, db as never);
    expect(await matchNewMail(context, { extract, db: db as never })).toMatchObject({ read: 0, imported: 0 });
    expect(context.install.settings.mail?.imported).toBe(2);
  }, 60_000);

  it("estimates and backfills older mail up to the cursor, idempotently", async () => {
    const context = await openExtension(user, expensesExtension.id, {}, db as never);
    const now = new Date("2026-12-03T00:00:00Z");
    expect(await estimateBackfill(context, 90, { db: db as never, now })).toMatchObject({ senders: 2, messages: 1 });
    expect(await backfillExtensionMail(context, { days: 90 }, { extract, db: db as never, now })).toMatchObject({ read: 1, imported: 1 });
    await backfillExtensionMail(await openExtension(user, expensesExtension.id, {}, db as never), { days: 90 }, { extract, db: db as never, now });
    expect((await context.records.list("expenses")).map((r) => r.data.amount).sort()).toEqual([12.5, 30, 9.99]);
  }, 60_000);

  it("keeps its place when the AI is unavailable", async () => {
    await mail("alerts@examplebank.com", "Purchase 5.00", "2026-12-04T08:00:00Z");
    const context = await openExtension(user, expensesExtension.id, {}, db as never);
    const result = await matchNewMail(context, { extract: async () => "unavailable", db: db as never });
    expect(result).toMatchObject({ read: 0, error: "ai_unavailable" });
    const retry = await matchNewMail(await openExtension(user, expensesExtension.id, {}, db as never), { extract, db: db as never });
    expect(retry).toMatchObject({ read: 1, imported: 1 });
  }, 60_000);
});
