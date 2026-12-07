import { expect, it } from "vitest";
import { buildAgentInput } from "./agent-runtime-prompt";
import { initialWorkspace } from "./sample-workspace";

it.each(["en", "zh-CN", "ja"] as const)("uses selected %s for future chat, triage, and draft summaries", locale => {
  const language = { en: "English", "zh-CN": "Simplified Chinese", ja: "Japanese" }[locale];
  for (const mode of ["chat", "triage_email_event", "process_email_event", "learn_from_sent_email"] as const) {
    const prompt = buildAgentInput({ mode, locale, workspaceSnapshot: initialWorkspace, userMessage: "日本語の資料を確認", inboundEmailEvent: { userId: "owner", resendEmailId: "message", routeKey: "owner", cc: [], bcc: [], messageId: "source", references: [], attachments: [], verificationMatched: false, from: "Source", to: ["owner@example.com"], subject: "日本語の原文", text: "日本語の原文を維持", receivedAt: "2026-11-07T00:00:00Z" } }, "native");
    expect(prompt).toContain(`in ${language}, the selected Albarque language`);
    expect(prompt).toContain("Do not retranslate saved messages or summaries");
    expect(prompt).toContain("Email draft bodies use their separately requested or resolved correspondence language");
    expect(prompt).not.toContain("Otherwise, use the language of the user's latest substantive message");
  }
});
