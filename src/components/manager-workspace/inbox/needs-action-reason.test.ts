import { describe, expect, it } from "vitest";
import type { InboxMessageListItem } from "@/lib/types";
import { needsActionReason } from "./needs-action-reason";

type Triage = InboxMessageListItem["triage"];
const triage = (queue: Triage["queue"], extra: Partial<Triage> = {}) =>
  ({ queue, disposition: "inbox", suggestedAction: "", ...extra }) as Triage;

describe("needsActionReason", () => {
  it("says a reply is owed for the reply queue", () => {
    expect(needsActionReason({ triage: triage("needs_reply") })).toEqual({ kind: "reply" });
  });

  it("names the task for the to-do queue, on one line", () => {
    expect(needsActionReason({ triage: triage("to_do", { suggestedAction: "  Sign the\n travel form " }) }))
      .toEqual({ kind: "todo", task: "Sign the travel form" });
    expect(needsActionReason({ triage: triage("to_do") })).toEqual({ kind: "todo", task: "" });
  });

  it("prefers the open request over a later head message", () => {
    const openRequest = { messageId: "m1", queue: "to_do", subject: "Form", sender: "a@example.com", receivedAt: "2026-12-06T00:00:00Z", suggestedAction: "Approve the budget" } as const;
    expect(needsActionReason({ triage: triage("fyi"), openRequest })).toEqual({ kind: "todo", task: "Approve the budget" });
  });

  it("gives no reason outside Needs action or once the conversation is closed", () => {
    expect(needsActionReason({ triage: triage("review") })).toBeNull();
    expect(needsActionReason({ triage: triage("fyi") })).toBeNull();
    expect(needsActionReason({ triage: triage("needs_reply", { disposition: "archived" }) })).toBeNull();
    expect(needsActionReason({ triage: triage("needs_reply", { disposition: "trash" }) })).toBeNull();
  });
});
