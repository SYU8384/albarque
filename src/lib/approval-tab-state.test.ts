import { describe, expect, it } from "vitest";
import {
  approvalTabVisibility,
  emailReplyTabLabel,
} from "./approval-tab-state";

describe("approval tab state", () => {
  it("shows reply drafts, rather than an empty canvas, on the reply-drafts tab", () => {
    expect(approvalTabVisibility("email")).toEqual({
      showEmailReplyPackets: true,
      showWorkspaceProposals: false,
    });
  });

  it("keeps both approval types visible in All and only workspace proposals in object tabs", () => {
    expect(approvalTabVisibility("all")).toEqual({
      showEmailReplyPackets: true,
      showWorkspaceProposals: true,
    });
    expect(approvalTabVisibility("Tasks")).toEqual({
      showEmailReplyPackets: false,
      showWorkspaceProposals: true,
    });
  });

  it("labels the count as reply drafts instead of generic email proposals", () => {
    expect(emailReplyTabLabel(14)).toBe("Reply drafts (14)");
    expect(emailReplyTabLabel(0)).toBe("Reply drafts");
  });
});
