import { describe, expect, it } from "vitest";
import { conditionMatchesMessage, literalConditionHolds } from "./email-triage-message";
import { normalizeEmailTriageRuleGroups } from "./email-triage-rules";
import { parseEmailTriageRuleGroups } from "@/lib/email-triage-rule-request";
import type { EmailMessageTriageRow } from "./email-triage-types";

const message = (patch: Partial<EmailMessageTriageRow> = {}): EmailMessageTriageRow => ({
  id: "m1",
  user_id: "u1",
  account_id: "acct-work",
  sender: "Mina Ito <mina@mail.hollin.jp>",
  normalized_from_email: "mina@mail.hollin.jp",
  recipients: ["me@example.com"],
  cc: ["team@lists.example.org"],
  subject: "Exam schedule",
  message_id: "<m1@hollin.jp>",
  references_header: [],
  attachment_summaries: [{ filename: "schedule.pdf" }],
  ...patch,
} as EmailMessageTriageRow);

describe("literal rule conditions", () => {
  it("matches a sender domain and its subdomains, with or without @", () => {
    expect(literalConditionHolds(message(), { matchType: "sender_domain", matchValue: "hollin.jp" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "sender_domain", matchValue: "@hollin.jp" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "sender_domain", matchValue: "other.jp" })).toBe(false);
    expect(literalConditionHolds(message({ normalized_from_email: "x@evilhollin.jp", sender: "x@evilhollin.jp" }), { matchType: "sender_domain", matchValue: "hollin.jp" })).toBe(false);
  });

  it("matches Sent to by exact address or domain across To and Cc", () => {
    expect(literalConditionHolds(message(), { matchType: "recipient", matchValue: "ME@example.com" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "recipient", matchValue: "example.org" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "recipient", matchValue: "other@example.com" })).toBe(false);
  });

  it("matches the receiving account, sender name and attachments", () => {
    expect(literalConditionHolds(message(), { matchType: "account", matchValue: "acct-work" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "account", matchValue: "acct-home" })).toBe(false);
    expect(literalConditionHolds(message(), { matchType: "sender_name_contains", matchValue: "mina" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "sender_name_contains", matchValue: "hollin" })).toBe(false);
    expect(literalConditionHolds(message(), { matchType: "has_attachment", matchValue: "yes" })).toBe(true);
    expect(literalConditionHolds(message({ attachment_summaries: [] }), { matchType: "has_attachment", matchValue: "yes" })).toBe(false);
    // Images shown inside the message are not files sent along.
    const logo = { filename: "logo.png", contentType: "image/png", contentId: "logo@x" };
    const banner = { filename: "art.jpg", contentType: "image/jpeg", disposition: "inline; filename=art.jpg" };
    expect(literalConditionHolds(message({ attachment_summaries: [logo, banner] }), { matchType: "has_attachment", matchValue: "yes" })).toBe(false);
    expect(literalConditionHolds(message({ attachment_summaries: [logo, { filename: "photo.jpg", contentType: "image/jpeg" }] }), { matchType: "has_attachment", matchValue: "yes" })).toBe(true);
  });

  it("keeps the older condition types working", () => {
    expect(literalConditionHolds(message(), { matchType: "exact_sender", matchValue: "mina@mail.hollin.jp" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "subject_contains", matchValue: "exam" })).toBe(true);
    expect(literalConditionHolds(message(), { matchType: "semantic_matches", matchValue: "school" })).toBe(false);
  });

  it("inverts Except when conditions", () => {
    expect(conditionMatchesMessage(message(), { matchType: "has_attachment", matchValue: "yes", negated: true })).toBe(false);
    expect(conditionMatchesMessage(message({ attachment_summaries: null }), { matchType: "has_attachment", matchValue: "yes", negated: true })).toBe(true);
  });
});

describe("rule groups with exceptions", () => {
  it("parses negated from requests and rejects a non-boolean", () => {
    expect(parseEmailTriageRuleGroups([{ conditions: [{ matchType: "sender_domain", matchValue: "hollin.jp" }, { matchType: "subject_contains", matchValue: "ad", negated: true }] }]))
      .toEqual([{ conditions: [{ matchType: "sender_domain", matchValue: "hollin.jp" }, { matchType: "subject_contains", matchValue: "ad", negated: true }] }]);
    expect(parseEmailTriageRuleGroups([{ conditions: [{ matchType: "sender_domain", matchValue: "x.jp", negated: "yes" }] }])).toBeUndefined();
  });

  it("needs one positive condition per group and no negated meaning", () => {
    expect(() => normalizeEmailTriageRuleGroups([{ conditions: [{ matchType: "subject_contains", matchValue: "ad", negated: true }] }])).toThrow();
    expect(() => normalizeEmailTriageRuleGroups([{ conditions: [{ matchType: "sender_domain", matchValue: "x.jp" }, { matchType: "semantic_matches", matchValue: "ads", negated: true }] }])).toThrow();
    expect(normalizeEmailTriageRuleGroups([{ conditions: [{ matchType: "sender_domain", matchValue: "@Hollin.JP" }, { matchType: "has_attachment", matchValue: "anything", negated: true }] }]))
      .toEqual([{ conditions: [{ matchType: "sender_domain", matchValue: "hollin.jp" }, { matchType: "has_attachment", matchValue: "yes", negated: true }] }]);
  });
});
