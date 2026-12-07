// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { parseEmailReport, recurringEmailReport } from "./recurring-email-report";
import { readRecurringRunEvidence } from "./recurring-run-evidence";
const m = vi.hoisted(() => ({ resolve: vi.fn(), model: vi.fn(), route: vi.fn(), policy: vi.fn(), encrypt: vi.fn(), decrypt: vi.fn() }));
vi.mock("./direct-provider", () => ({ callDirectModel: m.model, resolveDirectConnection: m.resolve }));
vi.mock("./llm-routing", () => ({ runWithLlmRouting: m.route }));
vi.mock("./email-account-policy", async original => ({ ...await original<typeof import("./email-account-policy")>(), emailAccountPolicy: m.policy }));
vi.mock("./user-data-keys", () => ({ encryptForUser: m.encrypt, decryptForUser: m.decrypt }));
const id = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const row = { id, provider: "gmail", sender: "office@example.test", subject: "Appointment", text_body: "Interview Tuesday", received_at: "2026-11-30T06:00:00Z" };
const input = { userId: "owner", runId: "run", query: "summarize hiring mail", since: "2026-11-29T08:00:00Z", until: "2026-11-30T08:00:00Z", signal: new AbortController().signal };
const reply = { overview: "One interview on Tuesday", findings: [{ source: 0, quote: "Interview Tuesday", summary: "A hiring update." }] };
function database(rows: unknown[] = [row], providers: string[] = ["gmail"]) {
  const reads: { table: string; filters: unknown[][] }[] = [];
  const db = { from(table: string) {
    const filters: unknown[][] = []; reads.push({ table, filters });
    const q = { select: () => q, eq: (...args: unknown[]) => { filters.push(args); return q; },
      in: (...args: unknown[]) => { filters.push(args); return q; }, neq: () => q,
      gt: (...args: unknown[]) => { filters.push(args); return q; }, lte: (...args: unknown[]) => { filters.push(args); return q; },
      order: () => q, limit: () => q, maybeSingle: async () => ({ data: { locale_preference: "en" } }),
      then: (f: Function) => f({ data: table === "email_messages" ? rows : providers.map(provider => ({ provider })) }) };
    return q;
  } };
  return { db: db as never, reads };
}
const permitted = { id: "mailbox", enabled: true, ai_enabled: true, automation_revision: 1, status: "connected" };
beforeEach(() => {
  vi.resetAllMocks();
  m.encrypt.mockResolvedValue("om_enc:v1:fixture");
  m.policy.mockResolvedValue(permitted);
  m.route.mockImplementation(async options => { await options.beforeInference(); return options.invoke({ model: { model_key: "m" }, connection: { runtime_ref: "c", applied_version: 3 } }); });
  m.model.mockResolvedValue({ text: JSON.stringify(reply), toolCalls: [], stopReason: "end_turn" });
});
it("reads only owned incoming mail within the cursor and seals both the report and its verified references", async () => {
  const { db, reads } = database();
  expect(await recurringEmailReport(input, db)).toEqual({ ciphertext: "om_enc:v1:fixture", hasMatches: true });
  expect(reads.every(read => read.filters.some(([key,value]) => key === "user_id" && value === "owner"))).toBe(true);
  expect(reads.find(read => read.table === "email_messages")?.filters).toEqual(expect.arrayContaining([["direction","incoming"],["processed_at",input.since],["processed_at",input.until]]));
  const saved = JSON.parse(m.encrypt.mock.calls[0][1]);
  expect(saved.report).toBe(reply.overview);
  expect(saved.matches[0]).toMatchObject({ url: "/inbox?message=" + id, title: "Appointment", summary: "A hiring update." });
  expect(JSON.stringify(m.route.mock.calls[0][0].usageContext)).not.toContain("hiring");
  expect(m.model.mock.calls[0][0].tools).toBeUndefined();
  m.decrypt.mockResolvedValue(JSON.stringify(saved));
  const result = await readRecurringRunEvidence("owner", { id: "run", source: "email", outcome: "matched", created_at: input.until,
    matches: [], report_ciphertext: "om_enc:v1:fixture" }, db);
  expect(result).toMatchObject(saved);
  expect(result).not.toHaveProperty("report_ciphertext");
  expect(m.decrypt).toHaveBeenCalledWith("owner", "om_enc:v1:fixture", db);
});
it("never infers from opted-out messages or represents a disconnected mailbox as an empty inbox", async () => {
  m.policy.mockResolvedValue({ ...permitted, ai_enabled: false });
  expect((await recurringEmailReport(input, database().db)).hasMatches).toBe(false);
  expect(m.model).not.toHaveBeenCalled();
  await expect(recurringEmailReport(input, database([], []).db)).rejects.toThrow("MAILBOX_UNAVAILABLE");
});
it("stops if mailbox consent changes before inference or after inference", async () => {
  m.policy.mockResolvedValueOnce(permitted).mockResolvedValueOnce({ ...permitted, automation_revision: 2 });
  await expect(recurringEmailReport(input, database().db)).rejects.toThrow("policy changed");
  expect(m.model).not.toHaveBeenCalled();
  m.policy.mockResolvedValueOnce(permitted).mockResolvedValueOnce(permitted).mockResolvedValueOnce({ ...permitted, enabled: false });
  await expect(recurringEmailReport(input, database().db)).rejects.toThrow("policy changed");
});
it("rejects unsupported quotes and references, keeps an empty report factual, and fails closed on plaintext storage", async () => {
  const source = { id, title: row.subject, sender: row.sender, received: row.received_at, text: row.text_body };
  for (const patch of [{ source: 4 }, { quote: "invented" }]) {
    expect(parseEmailReport(JSON.stringify({ ...reply, findings: [{ ...reply.findings[0], ...patch }] }), [source], "en")).toBeUndefined();
  }
  expect(parseEmailReport(JSON.stringify({ overview: "fabricated news", findings: [] }), [], "ja")?.report).not.toContain("fabricated");
  m.encrypt.mockResolvedValue("plain");
  await expect(recurringEmailReport(input, database([]).db)).rejects.toThrow("ENCRYPTION_FAILED");
});
