import { describe, expect, it } from "vitest";
import { AUTOMATED_UPDATE_TRIAGE_WAIT_MS, automatedNoticeUpdateGate, automatedSenderAddress, emailSenderKind, senderEarnsToday, senderFieldsFromEvent, senderFieldsFromRow } from "./email-sender-kind";

const mail = (fields: Partial<Parameters<typeof emailSenderKind>[0]> = {}) => ({
  fromEmail: "morita@uni.example", verificationMatched: false, ...fields,
});
const triage = (fields: Partial<Parameters<typeof senderEarnsToday>[0]["triage"]> = {}) =>
  ({ queue: "to_do", priority: "medium", flags: [], ...fields }) as Parameters<typeof senderEarnsToday>[0]["triage"];

describe("email sender kind", () => {
  it("recognizes system addresses by their local part", () => {
    for (const address of ["no-reply@sakura.example", "Sakura <noreply@sakura.example>", "do_not_reply@bank.example",
      "notifications+abc@github.example", "announce@ctr.kumo-card.co.jp", "payments-noreply@google.com",
      "CloudPlatform-noreply@google.com", "mailmagazine@shop.example", "newsletter@muji.example"]) {
      expect(automatedSenderAddress(address), address).toBe(true);
    }
    // Role addresses are not system-only: a person can write from them.
    for (const address of ["morita@uni.example", "infosec.lead@corp.example", "Security Team Lead <k.sato@corp.example>",
      "security@bank.example", "info@venue.example", "", undefined]) {
      expect(automatedSenderAddress(address), String(address)).toBe(false);
    }
  });

  it("classifies person, list and automated mail", () => {
    expect(emailSenderKind(mail())).toBe("person");
    expect(emailSenderKind(mail({ listId: "<lab.lists.example>" }))).toBe("list");
    expect(emailSenderKind(mail({ gmailLabels: ["INBOX", "CATEGORY_FORUMS"] }))).toBe("list");
    expect(emailSenderKind(mail({ gmailLabels: ["INBOX", "CATEGORY_UPDATES"] }))).toBe("automated");
    expect(emailSenderKind(mail({ listUnsubscribe: "<mailto:u@x.example>" }))).toBe("automated");
    expect(emailSenderKind(mail({ bulkIndicators: ["precedence_bulk"] }))).toBe("automated");
    expect(emailSenderKind(mail({ verificationMatched: true }))).toBe("automated");
    expect(emailSenderKind(mail({ triage: { flags: ["marketing"] } }))).toBe("automated");
    // A list sent from a system address is still a system notice.
    expect(emailSenderKind(mail({ fromEmail: "no-reply@lists.example", listId: "<x>" }))).toBe("automated");
    // Mailing-list subdomains classify as lists, while system@ on those domains stays automated.
    expect(emailSenderKind(mail({ fromEmail: "lab-grants02 <lab-grants02@list.hollin.jp>" }))).toBe("list");
    expect(emailSenderKind(mail({ fromEmail: "seminar-office <seminar-office@list.hollin.jp>" }))).toBe("list");
    expect(emailSenderKind(mail({ fromEmail: "system@list.hollin.jp" }))).toBe("automated");
    // A role address is a notice unless it asks the owner for a reply.
    expect(emailSenderKind(mail({ fromEmail: "security@bank.example", triage: { queue: "to_do" } }))).toBe("automated");
    expect(emailSenderKind(mail({ fromEmail: "hoshicard-info@mail.hoshi-card.co.jp", triage: { queue: "to_do" } }))).toBe("automated");
    expect(emailSenderKind(mail({ fromEmail: "info@venue.example", triage: { queue: "needs_reply" } }))).toBe("person");
  });

  it("maps stored rows and inbound events to the same sender kind", () => {
    const row = { sender: "Sakura <info@sakura.example>", list_unsubscribe: null, bulk_indicators: [], gmail_labels: ["INBOX"], verification_matched: false, triage_queue: "to_do" };
    expect(emailSenderKind(senderFieldsFromRow(row))).toBe("automated");
    expect(emailSenderKind(senderFieldsFromRow({ ...row, triage_queue: "needs_reply" }))).toBe("person");
    expect(emailSenderKind(senderFieldsFromEvent({ from: "no-reply@muji.example", verificationMatched: false }))).toBe("automated");
    expect(emailSenderKind(senderFieldsFromEvent({ from: "morita@uni.example", verificationMatched: false }))).toBe("person");
  });

  it("gates Updates for system notices on final triage", () => {
    const notice = { sender: "no-reply@sakura.example", triage_queue: "review", triage_source: "agent", triage_priority: "high", triage_flags: ["security"], triage_due_at: null };
    expect(automatedNoticeUpdateGate({ sender: "morita@uni.example" }, [], 0)).toBe("allow");
    expect(automatedNoticeUpdateGate({ ...notice, triage_queue: null }, [], 60_000)).toBe("defer");
    expect(automatedNoticeUpdateGate({ ...notice, triage_source: "fallback" }, [], 60_000)).toBe("defer");
    expect(automatedNoticeUpdateGate({ ...notice, triage_queue: null }, [], AUTOMATED_UPDATE_TRIAGE_WAIT_MS)).toBe("skip");
    expect(automatedNoticeUpdateGate(notice, [], 60_000)).toBe("skip");
    expect(automatedNoticeUpdateGate({ ...notice, triage_due_at: "2026-11-30T00:00:00Z" }, [], 60_000)).toBe("allow");
    expect(automatedNoticeUpdateGate(notice, ["scheduling"], 60_000)).toBe("allow");
    expect(automatedNoticeUpdateGate({ ...notice, triage_queue: "fyi" }, ["scheduling"], 60_000)).toBe("skip");
    expect(automatedNoticeUpdateGate({ ...notice, triage_disposition: "archived", triage_due_at: "2026-11-30T00:00:00Z" }, [], 60_000)).toBe("skip");
    expect(automatedNoticeUpdateGate({ ...notice, verification_matched: true, triage_due_at: "2026-11-30T00:00:00Z" }, [], 60_000)).toBe("skip");
  });

  it("judges bulk mail at once when its rule-based triage is final", () => {
    const bulk = { sender: "news@shop.example", list_unsubscribe: "<mailto:unsub@shop.example>", triage_source: "fallback", triage_queue: "fyi", triage_priority: "low", triage_flags: [], triage_due_at: null };
    // An AI pass is still coming: wait for it.
    expect(automatedNoticeUpdateGate({ ...bulk, triage_decision_evidence: { reviewState: "delayed", needsLlmConfirmation: true } }, [], 60_000)).toBe("defer");
    expect(automatedNoticeUpdateGate(bulk, [], 60_000)).toBe("defer");
    // Settled without AI on purpose: no AI pass follows, so decide now.
    const final = { ...bulk, triage_decision_evidence: { reviewState: "not_required", needsLlmConfirmation: false } };
    expect(automatedNoticeUpdateGate(final, [], 60_000)).toBe("skip");
    expect(automatedNoticeUpdateGate({ ...final, triage_queue: "review", triage_priority: "high", triage_due_at: "2026-11-30T00:00:00Z" }, [], 60_000)).toBe("allow");
    // A sender the user chose to have read with AI passes like a person.
    expect(automatedNoticeUpdateGate({ ...final, sender_reads_with_ai: true }, [], 60_000)).toBe("allow");
    expect(automatedNoticeUpdateGate({ ...bulk, sender_reads_with_ai: true }, [], 60_000)).toBe("allow");
  });

  it("lets automated mail through only with a deadline and a consequence", () => {
    const system = mail({ fromEmail: "no-reply@bank.example" });
    expect(senderEarnsToday({ ...system, triage: triage({ priority: "high", flags: ["security"] }) })).toBe(false);
    expect(senderEarnsToday({ ...system, triage: triage({ dueAt: "2026-11-30T00:00:00Z" }) })).toBe(true);
    expect(senderEarnsToday({ ...system, triage: triage({ flags: ["deadline"] }) })).toBe(false);
    expect(senderEarnsToday({ ...system, triage: triage({ flags: ["deadline", "risk"] }) })).toBe(true);
    expect(senderEarnsToday({ ...system, triage: triage({ priority: "low", flags: ["deadline"] }) })).toBe(false);
    expect(senderEarnsToday({ ...system, triage: triage({ priority: "low", flags: ["deadline", "risk"] }) })).toBe(true);
    expect(senderEarnsToday({ ...system, triage: triage({ flags: ["deadline", "marketing"] }) })).toBe(false);
    expect(senderEarnsToday({ ...mail({ verificationMatched: true }), triage: triage({ flags: ["deadline"] }) })).toBe(false);
  });

  it("lets list mail through when it asks for a reply or has a deadline, and a person always", () => {
    const list = mail({ listId: "<lab>" });
    expect(senderEarnsToday({ ...list, triage: triage() })).toBe(false);
    expect(senderEarnsToday({ ...list, triage: triage({ queue: "needs_reply" }) })).toBe(true);
    expect(senderEarnsToday({ ...list, triage: triage({ dueAt: "2026-11-30T00:00:00Z" }) })).toBe(true);
    expect(senderEarnsToday({ ...mail(), triage: triage({ priority: "low" }) })).toBe(true);
  });
});
