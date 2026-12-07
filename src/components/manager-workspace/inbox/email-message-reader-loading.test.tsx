import { expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import en from "@/messages/en.json";
import type { EmailConversationMessage, InboxMessageListItem } from "@/lib/types";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import { EmailMessageCard } from "./email-message-card";
const preferences = normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "English name", languageOverrides: { ja: { closingPhrase: "よろしくお願いいたします。", signatureName: "日本語名" }, zh: { closingPhrase: "此致", signatureName: "中文名" }, en: { closingPhrase: "Regards,", signatureName: "English profile" } } });
const message: InboxMessageListItem = { id: "manual-signature", fromEmail: "teacher@example.com", sender: "Teacher <teacher@example.com>", recipients: ["owner@example.com"], subject: "授業について", preview: "ご連絡ありがとうございます。", attachments: [], receivedAt: "2026-10-26T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } };
function props(): ComponentProps<typeof EmailMessageCard> {
 return { userId: "signature-test", message, availableLabels: [], forwardSignature: { closingPhrase: "Best,", signatureName: "English name" }, draftingPreferences: preferences, onSaveForwardSignature: vi.fn().mockResolvedValue(undefined), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn(), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn() };
}

it("renders the formatted email while conversation history is still loading", async () => {
  const body = { bodyHtml: "<p><strong>Formatted email</strong></p>", bodyText: "Formatted email", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 };
  const current: EmailConversationMessage = {
    ...body,
    id: message.id,
    fromEmail: message.fromEmail,
    toEmails: message.recipients,
    kind: "inbound",
    source: "stored",
    subject: message.subject,
    fromLabel: message.sender,
    occurredAt: message.receivedAt,
  };
  const later: EmailConversationMessage = {
    ...current,
    id: "later",
    subject: "Later reply",
    occurredAt: "2026-10-27T00:00:00Z",
  };
  const timings: number[] = [];
  const beforeTimeline: boolean[] = [];
  for (let run = 0; run < 5; run += 1) {
    let timelineFinished = false;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const bodyOnly = String(input).endsWith("?view=body");
      await new Promise(resolve => setTimeout(resolve, bodyOnly ? 40 : 350));
      if (!bodyOnly) timelineFinished = true;
      return Response.json(bodyOnly ? { message: body } : { message: { ...message, ...body, thread: [], conversation: { messages: [current, later] } } });
    });
    const start = performance.now();
    const view = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <EmailMessageCard {...props()} userId={"reader-timing-" + run} layout="pane" />
      </NextIntlClientProvider>,
    );
    try {
      await waitFor(() => expect(view.container.querySelector(".om-email-thread-html strong")).toHaveTextContent("Formatted email"), { interval: 5 });
      timings.push(Math.round(performance.now() - start));
      beforeTimeline.push(!timelineFinished);
      await view.findByText(/1 later message/);
      expect(view.container.querySelector(".om-email-thread-html strong")).toHaveTextContent("Formatted email");
    } finally {
      view.unmount();
      fetch.mockRestore();
    }
  }
  if (process.env.OM_BENCHMARK_EMAIL_READER === "1") {
    console.info("Formatted body times (ms): " + timings.join(", "));
  }
  expect(beforeTimeline).toEqual([true, true, true, true, true]);
});