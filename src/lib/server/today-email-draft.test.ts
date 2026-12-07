// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), usage: vi.fn(), packet: vi.fn() }));
vi.mock("./agent-invocation", () => ({ resolveAgentInvocation: async () => ({ run: mocks.run }) }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: mocks.usage }));
vi.mock("./review-store", () => ({ getReviewPacket: mocks.packet }));
vi.mock("./manager-conversations", () => ({ messageFromRow: (row: object) => row }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));

import { generateTodayEmailDraft } from "./today-email-draft";

const emailId = "11111111-1111-4111-8111-111111111111";
const proposalId = "22222222-2222-4222-8222-222222222222";
const updateId = "33333333-3333-4333-8333-333333333333";
const sender = "coordinator@example.org";
const suggestion = {
  toEmails: ["lee@example.org", "kai@example.org"],
  ccEmails: ["workshop@example.org"],
  subject: "Workshop rehearsal",
  body: "Will [your proposed time] work for the rehearsal?",
};

function fixtureDb() {
  const envelope = { user_id: "owner", account_id: "mailbox", provider: "gmail", gmail_thread_id: "thread", sender };
  const rows: Record<string, Array<Record<string, unknown>>> = {
    email_messages: [
      { ...envelope, id: emailId, subject: "Rehearsal", text_body: "Please propose a time." },
      { ...envelope, id: "earlier", text_body: "Send to lee@example.org and kai@example.org. Cc workshop@example.org." },
      { ...envelope, id: "other-account", account_id: "personal", text_body: "private@example.org" },
      { ...envelope, id: "other-owner", user_id: "another", text_body: "other@example.org" },
    ],
    manager_conversation_messages: [{
      id: updateId, user_id: "owner", role: "assistant", body: "Email the proposed time.", metadata: { updateFinding: true },
      updateFinding: { summary: "Rehearsal", nextStep: "Email the proposed time.", sources: [
        { type: "email", id: emailId, quotes: ["Please propose a time."], body: "Please propose a time." },
        { type: "email", id: "other-account", quotes: [], body: "private@example.org" },
      ] },
    }],
  };
  return { from(table: string) {
    let matched = rows[table] ?? [];
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { matched = matched.filter(row => row[key] === value); return query; },
      in: (key: string, values: unknown[]) => { matched = matched.filter(row => values.includes(row[key])); return query; },
      order: () => query,
      limit: (count: number) => { matched = matched.slice(0, count); return query; },
      maybeSingle: async () => ({ data: matched[0] ?? null, error: null }),
      then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: matched, error: null }).then(resolve),
    };
    return query;
  } } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.run.mockResolvedValue({ reply: JSON.stringify(suggestion) });
  mocks.packet.mockResolvedValue({ title: "Review rehearsal", sources: [{ id: emailId }] });
});

it.each([["email", emailId], ["proposal", proposalId], ["update", updateId]])(
  "prepares the same To and Cc from an earlier instruction for an %s item", async (kind, id) => {
    await expect(generateTodayEmailDraft("owner", { kind, id }, "en", undefined, fixtureDb()))
      .resolves.toEqual({ ...suggestion, accountId: "mailbox" });
    const options = mocks.run.mock.calls[0][1];
    expect(options).toMatchObject({ disableTools: true });
    expect(options.backgroundPrompt).toContain("Cc workshop@example.org");
    expect(options.backgroundPrompt).not.toContain("private@example.org");
    expect(options.backgroundPrompt).not.toContain("other@example.org");
  },
);
it.each([
  { toEmails: ["invented@example.org"] },
  { ccEmails: [suggestion.toEmails[0]] },
  { toEmails: [] },
  { subject: "Rehearsal\nCc: hidden@example.org" },
])("rejects invalid or unsupported address plans and subject fields: %o", async invalid => {
  mocks.run.mockResolvedValue({ reply: JSON.stringify({ ...suggestion, ...invalid }) });
  await expect(generateTodayEmailDraft("owner", { kind: "email", id: emailId }, "en", undefined, fixtureDb()))
    .rejects.toThrow("TODAY_EMAIL_DRAFT_UNAVAILABLE");
});
it("does not invoke the model for another owner's item", async () => {
  await expect(generateTodayEmailDraft("another", { kind: "email", id: emailId }, "en", undefined, fixtureDb()))
    .rejects.toThrow("TODAY_REVIEW_NOT_FOUND");
  expect(mocks.run).not.toHaveBeenCalled();
});

it("requests only a subject and recipients when opening the composer", async () => {
  mocks.run.mockResolvedValue({ reply: JSON.stringify({ toEmails: suggestion.toEmails, ccEmails: suggestion.ccEmails, subject: suggestion.subject }) });
  const result = await generateTodayEmailDraft("owner", { kind: "email", id: emailId }, "en", undefined, fixtureDb(), true);
  expect(result).toEqual({ ...suggestion, body: "", accountId: "mailbox" });
  expect(mocks.run.mock.calls[0][1].backgroundPrompt).toContain("Do not write or generate the email body.");
});
