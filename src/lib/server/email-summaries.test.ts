import { describe, expect, it } from "vitest";
import { defaultEmailBriefingSettings } from "@/lib/manager-routines";
import { buildFallbackEmailSummaryReport } from "./email-summaries";
import type { EmailSummarySourceItem } from "@/lib/types";

describe("email summaries", () => {
  it("keeps thread updates together across priority lanes and offers one reply action", () => {
    const base = { threadId: "thread", fromEmail: "prof@example.com", actionItems: [], receivedAt: "2026-10-12T00:00:00Z" };
    const report = buildFallbackEmailSummaryReport([{ ...base, messageId: "request", subject: "Request", summary: "Confirm by Tuesday.", actionItems: ["Confirm by Tuesday."], triageQueue: "needs_reply" }, { ...base, messageId: "update", subject: "Time update", summary: "Now at 13:00.", receivedAt: "2026-10-13T00:00:00Z", triageQueue: "fyi" }]);
    const topics = report.groups.flatMap(group => group.topics ?? []);
    expect(topics).toHaveLength(1);
    expect(topics[0].summary).toContain("Now at 13:00. Confirm by Tuesday.");
    expect(topics[0].actions).toHaveLength(1);
  });
  it("groups fallback report items by action priority", () => {
    const sourceItems: EmailSummarySourceItem[] = [
      {
        messageId: "message-1",
        draftId: "draft-1",
        fromEmail: "client@example.com",
        subject: "Booking request",
        summary: "Asked about June availability.",
        actionItems: ["Reply with dates"],
        state: "draft",
        receivedAt: "2026-06-02T00:00:00.000Z"
      },
      {
        messageId: "message-2",
        fromEmail: "newsletter@example.com",
        subject: "Weekly update",
        summary: "Industry update.",
        actionItems: [],
        receivedAt: "2026-06-01T00:00:00.000Z"
      }
    ];

    const report = buildFallbackEmailSummaryReport(sourceItems, "Last 7 days", "2026-06-03T00:00:00.000Z");

    expect(report.groups.find((group) => group.id === "needs_reply")?.items).toHaveLength(1);
    expect(report.groups.find((group) => group.id === "fyi")?.items).toHaveLength(1);
    expect(report.overview).toContain("2 recent email");
  });

  it("folds review items into the Actions group for the priorities format", () => {
    const sourceItems: EmailSummarySourceItem[] = [
      {
        messageId: "message-1",
        fromEmail: "partner@example.com",
        subject: "Contract review",
        summary: "Contract attached for review.",
        actionItems: [],
        triageQueue: "review",
        receivedAt: "2026-06-02T00:00:00.000Z"
      }
    ];

    const report = buildFallbackEmailSummaryReport(sourceItems, "Last 7 days", "2026-06-03T00:00:00.000Z", {
      settings: { ...defaultEmailBriefingSettings, format: "priorities_actions_waiting_fyi" }
    });

    expect(report.groups.find((group) => group.id === "review")).toBeUndefined();
    expect(report.groups.find((group) => group.id === "to_do")?.items).toHaveLength(1);
    expect(report.groups.find((group) => group.id === "to_do")?.label).toBe("Actions");
  });

  it("caps items per group for concise briefings", () => {
    const sourceItems: EmailSummarySourceItem[] = Array.from({ length: 8 }, (_, index) => ({
      messageId: `message-${index}`,
      fromEmail: "newsletter@example.com",
      subject: `Update ${index}`,
      summary: "Update.",
      actionItems: [],
      triageQueue: "fyi" as const,
      receivedAt: "2026-06-01T00:00:00.000Z"
    }));

    const concise = buildFallbackEmailSummaryReport(sourceItems, "Last 7 days", "2026-06-03T00:00:00.000Z", {
      settings: { ...defaultEmailBriefingSettings, detail: "concise" }
    });
    const detailed = buildFallbackEmailSummaryReport(sourceItems, "Last 7 days", "2026-06-03T00:00:00.000Z", {
      settings: { ...defaultEmailBriefingSettings, detail: "detailed" }
    });

    expect(concise.groups.find((group) => group.id === "fyi")?.items).toHaveLength(5);
    expect(detailed.groups.find((group) => group.id === "fyi")?.items).toHaveLength(8);
  });

  it("localizes fallback reports for zh-CN", () => {
    const report = buildFallbackEmailSummaryReport([], "最近 7 天", "2026-06-03T00:00:00.000Z", { locale: "zh-CN" });

    expect(report.title).toBe("邮件简报");
    expect(report.overview).toContain("没有可总结的邮件");
    expect(report.groups.find((group) => group.id === "needs_reply")?.label).toBe("优先处理");
  });
});
