import { describe, expect, it } from "vitest";
import { getEmailMessageActionModelV2 } from "./email-action-model";
import type { EmailTriageV2, InboxMessageListItem } from "@/lib/types";

const triage = { disposition: "inbox", queue: "needs_reply", priority: "medium" } as EmailTriageV2;
const message = (extra: Partial<InboxMessageListItem> = {}) =>
  ({ id: "m1", drafts: [], replyState: "none", workState: "none", ...extra }) as unknown as InboxMessageListItem;
const kinds = (model: ReturnType<typeof getEmailMessageActionModelV2>) => [
  ...model.replyActions, ...model.supportActions, ...(model.workAction ? [model.workAction] : []),
].map(action => action.kind);

describe("read-only Outlook accounts in the message actions", () => {
  it("offers reply and forward for an account that can send", () => {
    expect(kinds(getEmailMessageActionModelV2(message(), triage))).toEqual(expect.arrayContaining(["manual_reply", "auto_draft", "forward"]));
  });
  it("offers no reply, draft or forward when the account cannot send", () => {
    const model = getEmailMessageActionModelV2(message({ accountSendDisabled: true }), triage);
    expect(kinds(model)).not.toEqual(expect.arrayContaining(["manual_reply"]));
    for (const kind of ["manual_reply", "auto_draft", "draft", "open_draft", "forward"]) expect(kinds(model)).not.toContain(kind);
    expect(model.moveActions.length).toBeGreaterThan(0);
    expect(model.dangerActions.map(action => action.command)).toContain("mark_spam");
  });
});
