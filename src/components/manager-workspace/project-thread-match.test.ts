import { describe, expect, it } from "vitest";
import { matchesProjectThread } from "./project-thread-match";

const gmail = { accountKey: "account-1", threadKey: "gmail:g:thread-9" };
const imap = { accountKey: "account-1", threadKey: "outlook:m:<root@x>" };

describe("matchesProjectThread", () => {
  it("matches a Gmail reply by thread id within the same account", () => {
    expect(matchesProjectThread(gmail, { provider: "gmail", account_id: "account-1", gmail_thread_id: "thread-9" })).toBe(true);
    expect(matchesProjectThread(gmail, { provider: "gmail", account_id: "account-2", gmail_thread_id: "thread-9" })).toBe(false);
    expect(matchesProjectThread(gmail, { provider: "gmail", account_id: "account-1", gmail_thread_id: "other" })).toBe(false);
  });

  it("matches an account-less legacy row, whose server key is an account the browser cannot see", () => {
    expect(matchesProjectThread(gmail, { provider: "gmail", account_id: null, gmail_thread_id: "thread-9" })).toBe(true);
    expect(matchesProjectThread(gmail, { provider: "outlook", account_id: null, gmail_thread_id: "thread-9" })).toBe(false);
  });

  it("matches a deep reply whose root appears anywhere in its chain, not only first", () => {
    expect(matchesProjectThread(imap, { provider: "outlook", account_id: "account-1", in_reply_to: "<root@x>" })).toBe(true);
    expect(matchesProjectThread(imap, { provider: "outlook", account_id: "account-1", references_header: ["<older@x>", "<root@x>"], in_reply_to: "<mid@x>" })).toBe(true);
    expect(matchesProjectThread(imap, { provider: "outlook", account_id: "account-1", references_header: ["<other@x>"], in_reply_to: "<other2@x>", message_id: "<new@x>" })).toBe(false);
  });

  it("ignores a change without a provider", () => {
    expect(matchesProjectThread(gmail, { gmail_thread_id: "thread-9" })).toBe(false);
  });
});
