import { describe, expect, it } from "vitest";
import { fallbackBriefingTopics, validateBriefingGroups, meaningfulBriefingAction } from "./briefing-topics";
import type { EmailSummarySourceItem, EmailSummaryGroup } from "./types";
const old: EmailSummarySourceItem = { messageId: "old", threadId: "thread", fromEmail: "prof@example.com", subject: "Meeting", summary: "Please confirm by Tuesday.", actionItems: ["Confirm by Tuesday."], receivedAt: "2026-10-12T00:00:00Z", triageQueue: "needs_reply" };
const latest = { ...old, messageId: "latest", subject: "Re: Meeting", summary: "The meeting is now at 13:00.", actionItems: [], receivedAt: "2026-10-13T00:00:00Z" };
describe("briefing topics", () => {
  it("merges a thread, uses its latest update and retains earlier outstanding deadlines", () => {
    const topics = fallbackBriefingTopics([old, latest]);
    expect(topics).toHaveLength(1);
    expect(topics[0].summary).toBe("The meeting is now at 13:00. Confirm by Tuesday.");
    expect(topics[0].sourceMessageIds).toEqual(["latest", "old"]);
  });
  it("does not merge unrelated messages based on sender alone", () => {
    expect(fallbackBriefingTopics([old, { ...latest, threadId: undefined }])).toHaveLength(2);
    expect(meaningfulBriefingAction("No action needed; just note it.")).toBeUndefined();
  });
  it("hydrates full source subjects and changes draft generation into existing-draft review", () => {
    const group: EmailSummaryGroup = { id: "needs_reply", label: "Priorities", priority: "high", summary: "", items: [], topics: [{ id: "topic", title: "Meeting", summary: "Reply today", sourceMessageIds: ["old"], sources: [{ messageId: "old", subject: "invented" }], actions: [{ kind: "draft_reply", messageId: "old" }] }] };
    const result = validateBriefingGroups([group], [{ ...old, draftId: "draft" }]);
    expect(result[0].topics?.[0].sources?.[0].subject).toBe("Meeting");
    expect(result[0].topics?.[0].actions?.[0].kind).toBe("review_draft");
    expect(() => validateBriefingGroups([group], [])).toThrow(/invalid/);
    expect(() => validateBriefingGroups([group, group], [old])).toThrow(/duplicate/);
  });
});
