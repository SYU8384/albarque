import { describe, expect, it } from "vitest";
import type { EmailLabelSummary } from "@/lib/types";
import {
  isEmailChatRequest,
  normalizedMessageText,
  resolveEmailChatWindow,
  resolveRequestedCategory,
  selectEmailSummaryConnectors
} from "./email-chat-context";

describe("Manager email chat detection", () => {
  it("recognizes category-scoped inbox summary requests", () => {
    expect(isEmailChatRequest("Summarize my recent Hollin emails")).toBe(true);
  });

  it("recognizes direct requests to read the inbox", () => {
    expect(isEmailChatRequest("Can you read my latest inbox messages?")).toBe(true);
  });

  it("recognizes Chinese inbox summary requests and mixed-language input", () => {
    expect(isEmailChatRequest("给我总结一下最近的邮件")).toBe(true);
    expect(isEmailChatRequest("请 summarize 一下我的收件箱")).toBe(true);
  });

  it("recognizes Japanese inbox summary requests and localizes the date window", () => {
    expect(isEmailChatRequest("今日届いたメールを要約してください。")).toBe(true);
    expect(isEmailChatRequest("今日の作業をまとめてください。")).toBe(false);
    expect(resolveEmailChatWindow("今日届いたメールを要約してください。", "Asia/Tokyo", new Date("2026-08-07T04:00:00.000Z"), "ja")).toEqual({
      startsAt: "2026-08-06T15:00:00.000Z",
      endsAt: "2026-08-07T15:00:00.000Z",
      label: "今日（2026年8月7日）",
    });
  });

  it("does not expose mailbox context for unrelated chat", () => {
    expect(isEmailChatRequest("What should I work on today?")).toBe(false);
    expect(isEmailChatRequest("总结一下我今天的任务")).toBe(false);
  });
});

describe("Manager email chat selection helpers", () => {
  const labels = [{ id: "label-hollin", name: "Hollin", slug: "hollin", status: "active" }] as EmailLabelSummary[];

  it("combines configured mailboxes with permissions from the generic connectors table", () => {
    const gmail = { provider: "gmail" as const, status: "configured", auth_method: "oauth" };
    const outlook = { provider: "outlook" as const, status: "configured", auth_method: "smtp" };
    expect(selectEmailSummaryConnectors(
      [gmail, outlook],
      [
        { kind: "gmail", enabled_permissions: ["email_summary"] },
        { kind: "outlook", enabled_permissions: ["note_creation"] }
      ]
    )).toEqual([gmail]);
  });

  it("resolves active named categories without treating unscoped recent mail as unknown", () => {
    expect(resolveRequestedCategory("Summarize my recent Hollin emails", labels)).toMatchObject({ id: "label-hollin" });
    expect(resolveRequestedCategory("Summarize my recent emails", labels)).toBeUndefined();
    expect(resolveRequestedCategory("Summarize emails for 2026-08-04", labels)).toBeUndefined();
    expect(resolveRequestedCategory("Summarize emails from 2026-08-01 to 2026-08-03", labels)).toBeUndefined();
  });

  it("returns an honest unknown scope for an explicitly named missing category", () => {
    expect(resolveRequestedCategory("Summarize my recent Unknown Team emails", labels)).toBe("unknown");
  });

  it("uses the browser timezone for a calendar-day request", () => {
    const window = resolveEmailChatWindow("Summarize today's emails", "Asia/Tokyo", new Date("2026-08-07T04:00:00.000Z"));
    expect(window).toEqual({
      startsAt: "2026-08-06T15:00:00.000Z",
      endsAt: "2026-08-07T15:00:00.000Z",
      label: "Today (2026-08-07)"
    });
  });

  it("parses Chinese relative date expressions and renders Chinese labels", () => {
    const now = new Date("2026-08-07T04:00:00.000Z");
    expect(resolveEmailChatWindow("总结今天的邮件", "Asia/Tokyo", now, "zh-CN")).toEqual({
      startsAt: "2026-08-06T15:00:00.000Z",
      endsAt: "2026-08-07T15:00:00.000Z",
      label: "今天（2026-08-07）"
    });
    expect(resolveEmailChatWindow("看看昨天的邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-08-05T15:00:00.000Z", endsAt: "2026-08-06T15:00:00.000Z", label: "昨天（2026-08-06）"
    });
    expect(resolveEmailChatWindow("汇总本周邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-08-02T15:00:00.000Z", endsAt: "2026-08-07T15:00:00.000Z", label: "本周"
    });
    expect(resolveEmailChatWindow("总结上周邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-07-26T15:00:00.000Z", endsAt: "2026-08-02T15:00:00.000Z", label: "上周"
    });
  });

  it("parses Chinese day counts, dates, and date ranges", () => {
    const now = new Date("2026-08-07T04:00:00.000Z");
    expect(resolveEmailChatWindow("总结最近三天的邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-08-04T15:00:00.000Z", label: "最近 3 天（截至 2026-08-07）"
    });
    expect(resolveEmailChatWindow("总结近 21 天邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-07-17T15:00:00.000Z", label: "最近 21 天（截至 2026-08-07）"
    });
    expect(resolveEmailChatWindow("查看 2026年8月4日的邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-08-03T15:00:00.000Z", endsAt: "2026-08-04T15:00:00.000Z", label: "2026年8月4日"
    });
    expect(resolveEmailChatWindow("总结 2026年8月1日至2026年8月3日的邮件", "Asia/Tokyo", now, "zh-CN")).toMatchObject({
      startsAt: "2026-07-31T15:00:00.000Z", endsAt: "2026-08-03T15:00:00.000Z", label: "2026年8月1日至2026年8月3日"
    });
  });

  it("honors explicit ISO day and date-range requests", () => {
    const now = new Date("2026-08-07T04:00:00.000Z");
    expect(resolveEmailChatWindow("Summarize emails for 2026-08-04", "Asia/Tokyo", now)).toMatchObject({
      startsAt: "2026-08-03T15:00:00.000Z", endsAt: "2026-08-04T15:00:00.000Z", label: "2026-08-04"
    });
    expect(resolveEmailChatWindow("Summarize emails from 2026-08-01 to 2026-08-03", "Asia/Tokyo", now)).toMatchObject({
      startsAt: "2026-07-31T15:00:00.000Z", endsAt: "2026-08-03T15:00:00.000Z", label: "2026-08-01 to 2026-08-03"

  });
  });

  it("normalizes plaintext excerpts before the bounded context is built", () => {
    expect(normalizedMessageText(" First   line\r\n\r\n\r\nSecond line ", null)).toBe("First line\n\nSecond line");
  });
});
