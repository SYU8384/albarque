import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { EmailMessageCard, emailRuleHref } from "./email-message-card";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import type { ComponentProps } from "react";
import type { InboxMessageListItem } from "@/lib/types";

const nav = vi.hoisted(() => ({ navigateClient: vi.fn() }));
vi.mock("@/lib/client-navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), navigateClient: nav.navigateClient }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageBody: vi.fn().mockResolvedValue(undefined), getEmailMessageDetail: vi.fn().mockResolvedValue(undefined), saveManualDraft: vi.fn() }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => null }));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));

const triage = { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } as const;
const message: InboxMessageListItem = { id: "m1", fromEmail: "Mina@Hollin.jp", normalizedFromEmail: "mina@hollin.jp", sender: "Mina <Mina@Hollin.jp>", recipients: ["owner@example.com"], subject: "Exam", preview: "", attachments: [], receivedAt: "2026-12-06T00:00:00Z", workflowState: "important", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { ...triage, labels: [], suggestedLabels: [], dismissedLabels: [], flags: [], userLockedFields: [] } };

afterEach(() => { document.body.innerHTML = ""; });

it("seeds a rule from the sender, or the mailing list when there is one", () => {
  expect(new URL(emailRuleHref(message, "/inbox", "?workflow=important&refine=x"), "http://x").searchParams.toString())
    .toBe("workflow=important&manage=categories&manageCategory=workflow%3Aimportant&manageRule=new&ruleMatch=exact_sender&ruleValue=mina%40hollin.jp");
  const href = emailRuleHref({ ...message, listId: "course.hollin.jp" }, "/inbox", "");
  expect(href).toContain("ruleMatch=list_id");
  expect(href).toContain("ruleValue=course.hollin.jp");
});

it("offers Make a rule from this email in the More menu for received mail only", () => {
  const props = (item: InboxMessageListItem): ComponentProps<typeof EmailMessageCard> => ({ userId: "rule-test", message: item, availableLabels: [], forwardSignature: { closingPhrase: "Best,", signatureName: "Name" }, draftingPreferences: normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "Name" }), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn(), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), layout: "pane" });
  const view = render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...props(message)} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Make a rule from this email" }));
  expect(nav.navigateClient).toHaveBeenCalledWith(expect.stringContaining("ruleMatch=exact_sender&ruleValue=mina%40hollin.jp"));
  view.unmount();
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...props({ ...message, direction: "outgoing" })} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(screen.queryByRole("menuitem", { name: "Make a rule from this email" })).toBeNull();
});

it("offers Don't mark mail like this as Needs action, which opens a Keep out rule", () => {
  const props: ComponentProps<typeof EmailMessageCard> = { userId: "rule-test", message: { ...message, workflowState: "suggestions" }, availableLabels: [], forwardSignature: { closingPhrase: "Best,", signatureName: "Name" }, draftingPreferences: normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "Name" }), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn(), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), layout: "pane" };
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...props} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Don't mark mail like this as Needs action" }));
  expect(nav.navigateClient).toHaveBeenLastCalledWith(expect.stringContaining("manageCategory=workflow%3Asuggestions&manageRule=new&ruleMatch=exact_sender&ruleValue=mina%40hollin.jp&ruleMode=keep_out"));
});
