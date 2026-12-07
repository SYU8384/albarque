import { describe, expect, it } from "vitest";
import {
  fillSavedReplyBody, insertSavedReplyText, parseSavedReplyInput, savedRepliesForComposer, savedRepliesForScope,
  savedReplyRecipientName, suggestedSavedReplyName, type SavedReply,
} from "./email-saved-replies";
import { emailDraftIssues } from "./email-draft-quality";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const reply = (id: string, patch: Partial<SavedReply> = {}): SavedReply =>
  ({ id, accountId: null, language: null, name: id, body: id + " body", position: 0, updatedAt: "2026-12-06T00:00:00Z", ...patch });

describe("parseSavedReplyInput", () => {
  it("trims the name, normalizes line endings and language, and keeps a null scope for shared replies", () => {
    expect(parseSavedReplyInput({ name: "  Thanks ", body: "Hi {name},\r\nThanks!\r\n\r\n", language: "JA", accountId: "" }))
      .toEqual({ ok: true, value: { name: "Thanks", body: "Hi {name},\nThanks!", accountId: null, language: "ja" } });
    expect(parseSavedReplyInput({ name: "A", body: "b", accountId: ACCOUNT, language: "zh_CN", position: 3 }))
      .toEqual({ ok: true, value: { name: "A", body: "b", accountId: ACCOUNT, language: "zh-cn", position: 3 } });
  });

  it("refuses empty or oversize fields, bad account ids, languages and positions", () => {
    expect(parseSavedReplyInput({ name: " ", body: "x" })).toEqual({ ok: false, error: "name" });
    expect(parseSavedReplyInput({ name: "n".repeat(81), body: "x" })).toEqual({ ok: false, error: "name" });
    expect(parseSavedReplyInput({ name: "A", body: "  \n " })).toEqual({ ok: false, error: "body" });
    expect(parseSavedReplyInput({ name: "A", body: "b".repeat(5001) })).toEqual({ ok: false, error: "body" });
    expect(parseSavedReplyInput({ name: "A", body: "b".repeat(5000) }).ok).toBe(true);
    expect(parseSavedReplyInput({ name: "A", body: "b", accountId: "not-a-uuid" })).toEqual({ ok: false, error: "account" });
    expect(parseSavedReplyInput({ name: "A", body: "b", language: "Japanese!" })).toEqual({ ok: false, error: "language" });
    expect(parseSavedReplyInput({ name: "A", body: "b", language: 4 })).toEqual({ ok: false, error: "language" });
    expect(parseSavedReplyInput({ name: "A", body: "b", position: -1 })).toEqual({ ok: false, error: "position" });
    expect(parseSavedReplyInput(null)).toEqual({ ok: false, error: "name" });
  });
});

describe("which replies a composer offers", () => {
  const replies = [
    reply("shared-en", { language: "en", position: 0 }),
    reply("mine-ja", { accountId: ACCOUNT, language: "ja", position: 1 }),
    reply("other-mailbox", { accountId: OTHER, position: 0 }),
    reply("shared-any", { position: 2 }),
  ];

  it("offers shared replies and the mailbox's own, never another mailbox's, language matches first", () => {
    expect(savedRepliesForComposer(replies, { accountId: ACCOUNT, language: "ja" }).map(entry => entry.id)).toEqual(["mine-ja", "shared-en", "shared-any"]);
    expect(savedRepliesForComposer(replies, { accountId: ACCOUNT, language: "en" }).map(entry => entry.id)).toEqual(["shared-en", "mine-ja", "shared-any"]);
    expect(savedRepliesForComposer(replies, { accountId: null }).map(entry => entry.id)).toEqual(["shared-en", "shared-any"]);
  });

  it("splits Settings scopes by mailbox", () => {
    expect(savedRepliesForScope(replies, null).map(entry => entry.id)).toEqual(["shared-en", "shared-any"]);
    expect(savedRepliesForScope(replies, OTHER).map(entry => entry.id)).toEqual(["other-mailbox"]);
  });
});

describe("filling {name}", () => {
  it("uses the display name of the address header and leaves the token when there is none", () => {
    expect(savedReplyRecipientName("\"Dana Lee\" <dana@example.com>")).toBe("Dana Lee");
    expect(savedReplyRecipientName("dana@example.com")).toBe("");
    expect(fillSavedReplyBody("Hi {name}, thanks {name}.", "Dana Lee")).toBe("Hi Dana Lee, thanks Dana Lee.");
    expect(fillSavedReplyBody("Hi {name},", "")).toBe("Hi {name},");
  });

  it("flags a leftover {name} in the composer quality notice", () => {
    expect(emailDraftIssues("Hi {name},\nThanks.")).toContain("placeholder");
    expect(emailDraftIssues("Hi Dana,\nThanks.")).not.toContain("placeholder");
  });
});

describe("insertSavedReplyText", () => {
  it("inserts at the caret, separating the reply from the words around it", () => {
    expect(insertSavedReplyText("", { start: 0, end: 0 }, "Thanks!")).toMatchObject({ text: "Thanks!", selection: { start: 7, end: 7 } });
    const middle = insertSavedReplyText("Hi Dana,Best", { start: 8, end: 8 }, "Thanks!");
    expect(middle.text).toBe("Hi Dana,\n\nThanks!\nBest");
    expect(middle.selection).toEqual({ start: 17, end: 17 });
    expect(insertSavedReplyText("Hi Dana,\n", { start: 9, end: 9 }, "Thanks!").text).toBe("Hi Dana,\nThanks!");
  });

  it("replaces a selection and appends when there is no caret", () => {
    const replaced = insertSavedReplyText("Hi Dana,\nOLD\nBest", { start: 9, end: 12 }, "New text");
    expect(replaced.text).toBe("Hi Dana,\nNew text\nBest");
    expect(replaced.replaced).toEqual({ start: 9, end: 12, inserted: "New text" });
    expect(insertSavedReplyText("Hi", null, "Thanks").text).toBe("Hi\n\nThanks");
    expect(insertSavedReplyText("Hi", { start: 99, end: 120 }, "Thanks").text).toBe("Hi\n\nThanks");
  });
});

it("suggests a short name from the first line", () => {
  expect(suggestedSavedReplyName("\n  Thanks for reaching out  \nMore")).toBe("Thanks for reaching out");
  expect(suggestedSavedReplyName("Thank you for the detailed proposal and the timeline you shared")).toBe("Thank you for the detailed proposal and…");
});
