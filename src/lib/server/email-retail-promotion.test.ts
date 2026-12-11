import { it, expect, vi } from "vitest";
import { fallbackEmailTriageV2 } from "./email-triage-classification";
import { resolveAgentTriageWithServerPolicy } from "./email-triage-policy-resolution";
import type { AgentEmailTriageResult, InboundEmailEvent } from "@/lib/types";
import type { EmailMessageTriageRow, SupabaseLike } from "./email-triage-types";

// These tests pass a stand-in database without tables; no sender here asked for AI reading.
const readsWithAi = vi.hoisted(() => vi.fn(async () => false));
vi.mock("./email-sender-ai", async (original) => ({ ...await original<typeof import("./email-sender-ai")>(), senderReadsWithAi: readsWithAi }));

const promo = {
  userId: "owner", resendEmailId: "fixture", routeKey: "fixture",
  from: "Store <hello@store.example>", to: [], cc: [], bcc: [], references: [],
  messageId: "<fixture@store.example>", receivedAt: "2026-11-04T12:00:39Z",
  subject: "Steel Toe Dealer Boots - Classics - Accessories",
  text: "Free shipping with all footwear orders over £100. Shop now. Please be vigilant of scam / phishing websites currently circulating.",
  listUnsubscribe: "<https://store.example/unsubscribe>",
  gmailLabels: ["CATEGORY_PROMOTIONS"], verificationMatched: false, attachments: [],
} satisfies InboundEmailEvent;

const fyi = {
  relevance: "generic_bulk", action: "none", confidence: 0.99, evidence: [],
  reason: "Retail marketing newsletter", summary: "Footwear", suggestedAction: "Read if useful",
  queue: "fyi", priority: "low", disposition: "inbox", flags: [], topicSlugs: [], customLabelSlugs: [],
} satisfies AgentEmailTriageResult;

const fallback = (event: InboundEmailEvent) =>
  fallbackEmailTriageV2(event, { verificationMatched: false, providerConfirmation: false });

const policy = (event: InboundEmailEvent) =>
  resolveAgentTriageWithServerPolicy("owner", fyi, event, { sender: event.from } as EmailMessageTriageRow, {} as SupabaseLike);

it("keeps a shipping offer with a generic phishing warning in FYI", async () => {
  expect((await policy(promo)).triage).toMatchObject({ queue: "fyi", priority: "low", flags: [] });
  expect(fallback(promo)).toMatchObject({ queue: "fyi", priority: "low", flags: [] });
});

it("keeps a personal order confirmation visible even with the same promotional footer", async () => {
  const event = { ...promo, subject: "Your order is confirmed", text: "Your order number is 12345. " + promo.text };
  expect((await policy(event)).triage.reason).toContain("Routine transaction update");
  expect(fallback(event).reason).toContain("Routine transaction update");
});

it("retains a security flag on an actual account lock with the same footer", async () => {
  const event = { ...promo, subject: "Security alert: account locked", text: "Your account has been locked after a suspicious login. " + promo.text };
  expect(fallback(event).queue).not.toBe("fyi");
  expect(fallback(event).flags).toContain("security");
  const { triage } = await policy(event);
  expect(triage.queue).not.toBe("fyi");
  expect(triage.flags).toContain("security");
});

it("fails the attempt, so it is retried, when the sender's AI-reading choice can't be read", async () => {
  readsWithAi.mockRejectedValueOnce(new Error("database unavailable"));
  await expect(policy(promo)).rejects.toThrow("database unavailable");
});
