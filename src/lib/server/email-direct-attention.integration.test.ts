// @vitest-environment node
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";
import { createLocalSupabaseClient } from "./local-db/client";
import type { SupabaseLike } from "./email-triage-types";

// Without AI, triage still puts a person's question, or a reply to your email, in Needs action.

const capabilities = vi.hoisted(() => vi.fn());
vi.mock("./ai-capabilities", async (original) => ({ ...(await original<object>()), getAiCapabilities: capabilities }));
const ROUTE_KEY = "rte_direct";

let database: LocalDatabase;
let db: SupabaseLike;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  store.__albarqueLocalDatabase = Promise.resolve(database);
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  db = createLocalSupabaseClient("service_role", async () => database) as unknown as SupabaseLike;
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
});

beforeEach(async () => {
  capabilities.mockResolvedValue({ permitted: false, available: false, reason: "not_connected" });
  await database.pg.exec("delete from public.email_triage_events; delete from public.email_message_labels; delete from public.email_messages;");
});

async function message(overrides: Record<string, unknown> = {}) {
  const columns = {
    user_id: LOCAL_USER_ID, route_key: ROUTE_KEY, resend_email_id: randomUUID(),
    sender: "Dana <dana@partner.example>", normalized_from_email: "dana@partner.example",
    subject: "Lunch", text_body: "Are you free for lunch on Thursday?", message_id: `<${randomUUID()}@partner.example>`,
    received_at: "2026-12-01T09:00:00Z", direction: "incoming", recipients: ["owner@example.org"], references_header: [],
    triage_queue: "review", triage_priority: "medium", triage_disposition: "inbox", triage_source: "fallback",
    classifier_source: "fallback", triage_updated_at: "2026-12-01T09:00:01Z",
    ...overrides,
  };
  const names = Object.keys(columns);
  const { rows } = await database.pg.query<{ id: string }>(
    `insert into public.email_messages (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
    Object.values(columns),
  );
  return rows[0].id;
}
const stored = async (id: string) => (await database.pg.query<Record<string, unknown>>("select triage_queue, classifier_source, triage_decision_evidence from public.email_messages where id = $1", [id])).rows[0];

describe("Needs action without AI", () => {
  it("moves a person's direct question to Needs action", async () => {
    const { reclassifyEmailMessage } = await import("./email-triage");
    const id = await message();
    await reclassifyEmailMessage(LOCAL_USER_ID, id, "sync", db);
    expect(await stored(id)).toMatchObject({ triage_queue: "needs_reply", classifier_source: "fallback", triage_decision_evidence: expect.objectContaining({ evidence: ["no_ai_direct_question"] }) });
  });

  it("moves a reply to an email you sent to Needs action", async () => {
    const { reclassifyEmailMessage } = await import("./email-triage");
    const sentId = "<sent-1@example.org>";
    await message({ direction: "outgoing", sender: "Owner <owner@example.org>", normalized_from_email: "owner@example.org", recipients: ["dana@partner.example"], subject: "Draft contract", text_body: "Here is the draft contract.", message_id: sentId, received_at: "2026-12-01T08:00:00Z", triage_queue: "fyi" });
    const id = await message({ subject: "Re: Draft contract", text_body: "I made two changes to section 3, see attached.", in_reply_to: sentId, references_header: [sentId] });
    await reclassifyEmailMessage(LOCAL_USER_ID, id, "sync", db);
    expect(await stored(id)).toMatchObject({ triage_queue: "needs_reply", triage_decision_evidence: expect.objectContaining({ evidence: ["no_ai_reply_to_you"] }) });
  });

  it("leaves a plain thank-you and an unprompted statement where they were", async () => {
    const { reclassifyEmailMessage } = await import("./email-triage");
    const thanks = await message({ text_body: "Thanks!" });
    const statement = await message({ text_body: "The office will be closed on Friday." });
    await reclassifyEmailMessage(LOCAL_USER_ID, thanks, "sync", db);
    await reclassifyEmailMessage(LOCAL_USER_ID, statement, "sync", db);
    expect((await stored(thanks)).triage_queue).toBe("review");
    expect((await stored(statement)).triage_queue).toBe("review");
  });

  it("leaves a newsletter that asks a question where it was", async () => {
    const { reclassifyEmailMessage } = await import("./email-triage");
    const id = await message({ sender: "News <news@shop.example>", normalized_from_email: "news@shop.example", list_id: "deals.shop.example", text_body: "Ready for the holidays?" });
    await reclassifyEmailMessage(LOCAL_USER_ID, id, "sync", db);
    expect((await stored(id)).triage_queue).toBe("review");
  });
});
