import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { EmailMessageCard } from "./email-message-card";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import type { ComponentProps } from "react";
import type { EmailLabelSummary, InboxMessageListItem, PendingEmailDraft } from "@/lib/types";
import { EmailSendSafetyContext, type EmailSendSafety } from "@/components/email/email-send-safety-context";
const api = vi.hoisted(() => ({ detail: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageBody: vi.fn().mockResolvedValue(undefined), getEmailMessageDetail: api.detail, saveManualDraft: api.save }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => null }));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));
const preferences = normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "English name", languageOverrides: { ja: { closingPhrase: "よろしくお願いいたします。", signatureName: "日本語名" }, zh: { closingPhrase: "此致", signatureName: "中文名" }, en: { closingPhrase: "Regards,", signatureName: "English profile" } } });
const message: InboxMessageListItem = { id: "manual-signature", fromEmail: "teacher@example.com", sender: "Teacher <teacher@example.com>", recipients: ["owner@example.com"], subject: "授業について", preview: "ご連絡ありがとうございます。", attachments: [], receivedAt: "2026-10-26T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } };
function props(overrides: Partial<ComponentProps<typeof EmailMessageCard>> = {}): ComponentProps<typeof EmailMessageCard> {
 return { userId: "signature-test", message, availableLabels: [], forwardSignature: { closingPhrase: "Best,", signatureName: "English name" }, draftingPreferences: preferences, onSaveForwardSignature: vi.fn().mockResolvedValue(undefined), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn(), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), ...overrides };
}
function view(p = props()) { return render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>); }
async function openReply() { fireEvent.click(screen.getByRole("button", { name: /^Reply$/ })); expect(screen.queryByRole("menu", { name: "Reply" })).not.toBeInTheDocument(); await screen.findByLabelText("Reply signature name"); }
beforeEach(() => { clearClientResourceCacheForUser("signature-test"); vi.clearAllMocks(); api.detail.mockResolvedValue({ ...message, bodyText: message.preview, thread: [] }); api.save.mockResolvedValue({}); });
it("selects the original Japanese email's signature and saves only that language default", async () => {
 const p = props(); view(p); await openReply();
 expect(screen.getByLabelText("Reply signature name")).toHaveValue("日本語名");
 expect(screen.getByLabelText("Reply signature closing phrase")).toHaveValue("よろしくお願いいたします。");
 fireEvent.change(screen.getByLabelText("Reply signature name"), { target: { value: "新しい日本語名" } });
 fireEvent.click(screen.getByRole("button", { name: "Save as default" }));
 await waitFor(() => expect(p.onSaveForwardSignature).toHaveBeenCalledWith({ closingPhrase: "よろしくお願いいたします。", signatureName: "新しい日本語名" }, "ja"));
});
it.each([["Hello", "Thank you.", "English profile", "en"], ["通知", "感谢您的来信。", "中文名", "zh"]])("selects and saves %s using its language profile", async (subject, preview, name, language) => {
 const p=props({ message: { ...message, subject, preview } }); api.detail.mockResolvedValue({ ...p.message, bodyText: preview, thread: [] }); view(p); await openReply();
 expect(screen.getByLabelText("Reply signature name")).toHaveValue(name);
 fireEvent.change(screen.getByLabelText("Reply signature name"), { target: { value: "Edited" } }); fireEvent.click(screen.getByRole("button", { name: "Save as default" }));
 await waitFor(() => expect(p.onSaveForwardSignature).toHaveBeenCalledWith(expect.objectContaining({ signatureName: "Edited" }), language));
});

it("updates untouched signatures after account profiles arrive but preserves manual edits", async () => {
 const p = props({ draftingPreferences: normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "Initial" }) });
 const v = view(p); await openReply();
 v.rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} draftingPreferences={preferences}/></NextIntlClientProvider>);
 expect(screen.getByLabelText("Reply signature name")).toHaveValue("日本語名");
 fireEvent.change(screen.getByLabelText("Reply signature name"), { target: { value: "Manual name" } });
 v.rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
 expect(screen.getByLabelText("Reply signature name")).toHaveValue("Manual name");
 fireEvent.change(screen.getByRole("textbox", { name: /Manual reply for/ }), { target: { value: "English reply text" } });
 expect(screen.getByLabelText("Reply signature name")).toHaveValue("Manual name");
});
it.each([false, true])("uses late original body language without overwriting a manual edit (%s)", async edited => {
 let finish!: (value: unknown) => void;
 const p=props({ message: { ...message, id: `late-${edited}`, subject: "Research", preview: "" } });
 api.detail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
 view(p); await openReply();
 expect(screen.getByLabelText("Reply signature name")).toHaveValue("English profile");
 if (edited) fireEvent.change(screen.getByLabelText("Reply signature name"), { target: { value: "Custom" } });
 await act(async () => finish({ ...p.message, bodyText: "ご連絡ありがとうございます。", thread: [] }));
 expect(screen.getByLabelText("Reply signature name")).toHaveValue(edited ? "Custom" : "日本語名");
});
it("saves the visible signature with the manual draft without changing defaults", async () => {
 const p=props(); view(p); await openReply();
 fireEvent.change(screen.getByRole("textbox", { name: /Manual reply for/ }), { target: { value: "ご連絡ありがとうございます。" } });
 fireEvent.change(screen.getByLabelText("Reply signature name"), { target: { value: "Draft-only name" } });
 fireEvent.click(screen.getByRole("button", { name: /Save.*draft/i }));
 await waitFor(() => expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ composeSignature: { closingPhrase: "よろしくお願いいたします。", signatureName: "Draft-only name" } })));
 expect(p.onSaveForwardSignature).not.toHaveBeenCalled();
});

async function openForward() {
 fireEvent.click(screen.getByRole("button", { name: "More" }));
 fireEvent.click(screen.getByRole("menuitem", { name: "Forward" }));
 const composer = await screen.findByRole("group", { name: "Forward composer" });
 fireEvent.click(within(composer).getByText("Signature", { selector: "summary" }));
}
it.each([
 ["授業について", "ご連絡ありがとうございます。", "日本語名", "よろしくお願いいたします。", "ja"],
 ["Research", "Thank you.", "English profile", "Regards,", "en"],
 ["通知", "感谢您的来信。", "中文名", "此致", "zh"],
])("uses the original %s email language for forwarding and its saved default", async (subject, preview, name, closing, language) => {
 const p=props({ message: { ...message, subject, preview } });
 api.detail.mockResolvedValue({ ...p.message, bodyText: preview, thread: [] });
 view(p); await openForward();
 expect(screen.getByLabelText("Signature name", { exact: true })).toHaveValue(name);
 expect(screen.getByLabelText("Signature closing phrase", { exact: true })).toHaveValue(closing);
 fireEvent.change(screen.getByLabelText("Signature name", { exact: true }), { target: { value: "Edited forward name" } });
 fireEvent.click(screen.getByRole("button", { name: "Save as default" }));
 await waitFor(() => expect(p.onSaveForwardSignature).toHaveBeenCalledWith({ closingPhrase: closing, signatureName: "Edited forward name" }, language));
});
it.each([false, true])("refreshes forwarding language after message hydration while protecting edits (%s)", async edited => {
 let finish!: (value: unknown) => void;
 const p=props({ message: { ...message, id: `forward-late-${edited}`, subject: "Research", preview: "" } });
 api.detail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
 view(p); await openForward();
 expect(screen.getByLabelText("Signature name", { exact: true })).toHaveValue("English profile");
 if (edited) fireEvent.change(screen.getByLabelText("Signature name", { exact: true }), { target: { value: "Custom forward name" } });
 await act(async () => finish({ ...p.message, bodyText: "ご連絡ありがとうございます。", thread: [] }));
 expect(screen.getByLabelText("Signature name", { exact: true })).toHaveValue(edited ? "Custom forward name" : "日本語名");
});
it("refreshes untouched forward defaults after account settings arrive and keeps explicit edits", async () => {
 const p=props({ draftingPreferences: normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "Initial" }) });
 const v=view(p); await openForward();
 v.rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} draftingPreferences={preferences}/></NextIntlClientProvider>);
 expect(screen.getByLabelText("Signature name", { exact: true })).toHaveValue("日本語名");
 fireEvent.change(screen.getByLabelText("Signature closing phrase", { exact: true }), { target: { value: "Custom closing" } });
 v.rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
 expect(screen.getByLabelText("Signature closing phrase", { exact: true })).toHaveValue("Custom closing");
 fireEvent.change(screen.getByRole("textbox", { name: "Message (optional)" }), { target: { value: "English forwarding note" } });
 expect(screen.getByLabelText("Signature closing phrase", { exact: true })).toHaveValue("Custom closing");
});

it("shows the receiving account in a multi-account reading pane only", () => {
  const p = props({
    layout: "pane",
    showReceivingAccount: true,
    message: { ...message, accountEmail: "linwen@ruri.hollin.jp" },
  });
  const v = view(p);
  expect(screen.getByLabelText("Received by linwen@ruri.hollin.jp")).toHaveClass("om-inbox-account-badge");
  v.rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} showReceivingAccount={false}/></NextIntlClientProvider>);
  expect(screen.queryByLabelText("Received by linwen@ruri.hollin.jp")).not.toBeInTheDocument();
});

it("shows the sending account for the owner's own sent reply", () => {
  view(props({
    layout: "pane",
    showReceivingAccount: true,
    message: { ...message, direction: "outgoing", accountEmail: "linwen@gmail.com" },
  }));
  expect(screen.getByLabelText("Sent from linwen@gmail.com")).toHaveTextContent("Sent from linwen@gmail.com");
  expect(screen.queryByLabelText("Received by linwen@gmail.com")).not.toBeInTheDocument();
});

it("organizes an older email with separate conversation status and message categories", async () => {
  const version = "2026-11-05T00:00:00Z";
  const category: EmailLabelSummary = {
    id: "custom-1", slug: "teaching", name: "Teaching", kind: "custom", description: "",
    status: "active", isHidden: false, isPinned: false, routingInstructions: "",
    counterexamples: "", applicationMode: "auto", createdBy: "user", showInUnfilteredInbox: true,
  };
  const hidden = { ...category, id: "hidden", name: "Hidden category", isHidden: true };
  const internal = { ...category, id: "internal", name: "Internal topic", kind: "system_topic" as const };
  const selected = { ...message, triage: { ...message.triage, suggestedLabels: [internal], dismissedLabels: [category] } };
  const detail = { ...selected, conversationHeadId: "latest", triage: { ...selected.triage, queue: "waiting" as const, reason: "The recipient is preparing a reply.", updatedAt: version }, bodyText: selected.preview, thread: [] };
  const onCommand = vi.fn().mockResolvedValue({ ...detail, triage: { ...detail.triage, queue: "review", reason: "Moved to review." } });
  const onTriageChange = vi.fn().mockResolvedValue({ ...selected, triage: { ...selected.triage, labels: [category] } });
  api.detail.mockResolvedValue(detail);
  view(props({ message: selected, availableLabels: [category, hidden, internal], onCommand, onTriageChange }));

  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Triage details" }));
  const sheet = within(screen.getByRole("dialog", { name: "Mail status and categories" }));
  const status = sheet.getByRole("combobox", { name: "Mail status" });
  const categories = sheet.getByRole("combobox", { name: "Add category" });
  expect(sheet.getAllByRole("combobox")).toHaveLength(2);
  await waitFor(() => expect(status).toHaveValue("fyi"));
  expect(status).not.toHaveAccessibleDescription(/recipient is preparing a reply/);
  expect(sheet.queryByRole("option", { name: "Waiting" })).toBeNull();
  expect(sheet.queryByRole("option", { name: "Internal topic" })).toBeNull();
  expect(sheet.queryByRole("option", { name: "Hidden category" })).toBeNull();

  fireEvent.change(categories, { target: { value: category.id } });
  await sheet.findByRole("button", { name: "Remove Teaching" });
  expect(onTriageChange).toHaveBeenCalledExactlyOnceWith({ addLabelIds: [category.id] });
  expect(onCommand).not.toHaveBeenCalled();

  fireEvent.change(status, { target: { value: "important" } });
  await waitFor(() => expect(status).toHaveValue("important"));
  expect(sheet.getByText("Moved to review.")).toBeVisible();
  expect(onCommand).toHaveBeenCalledExactlyOnceWith("mark_important", expect.objectContaining({
    id: selected.id, conversationHeadId: "latest", triage: expect.objectContaining({ updatedAt: version }),
  }), true);
  expect(sheet.getByRole("button", { name: "Remove Teaching" })).toBeInTheDocument();
});

it.each([true, false])("restores the single-message read toggle in Mark (%s)", async isUnread => {
 const onReadStateChange = vi.fn().mockResolvedValue(undefined);
 const toolbar = document.createElement("div"); document.body.append(toolbar); const v = view(props({ layout: "pane", toolbarTarget: toolbar, message: { ...message, isUnread }, onReadStateChange }));
 fireEvent.click(screen.getByRole("button", { name: "Mark" }));
 fireEvent.click(screen.getByRole("menuitem", { name: isUnread ? "Mark as read" : "Mark as unread" }));
 await waitFor(() => expect(onReadStateChange).toHaveBeenCalledExactlyOnceWith(!isUnread)); v.unmount(); toolbar.remove();
});
const replyDraft = { id: "reply-1", draftKind: "reply", provider: "gmail", fromEmail: "teacher@example.com", toEmail: "teacher@example.com", toEmails: ["teacher@example.com"], subject: "Re: 授業について", summary: "", suggestedReply: "ありがとうございます。", actionItems: [], state: "draft", attachments: [], receivedAt: "2026-10-26T00:00:00Z", updatedAt: "v1" } as unknown as PendingEmailDraft;
function safety(sending: string[]): EmailSendSafety { return { enabled: true, sends: [], isSending: id => sending.includes(id), cancel: async () => true }; }
function viewWithSafety(p: ComponentProps<typeof EmailMessageCard>, sending: string[]) {
 return <NextIntlClientProvider locale="en" messages={en}><EmailSendSafetyContext.Provider value={safety(sending)}><EmailMessageCard {...p}/></EmailSendSafetyContext.Provider></NextIntlClientProvider>;
}
it("shows Sending… instead of the draft while its send is queued, and offers the draft again after Undo", async () => {
 const p = props({ message: { ...message, drafts: [replyDraft] } });
 const v = render(viewWithSafety(p, ["reply-1"]));
 expect(screen.getByText("Sending…")).toHaveAttribute("role", "status");
 expect(screen.queryByRole("region", { name: "Active email drafts" })).not.toBeInTheDocument();
 v.rerender(viewWithSafety(p, []));
 expect(screen.queryByText("Sending…")).not.toBeInTheDocument();
 expect(screen.getByRole("region", { name: "Active email drafts" })).toBeInTheDocument();
 expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("keeps Sending… on the card after a sent draft leaves the message, until the queue settles", async () => {
 const onSendDraft = vi.fn().mockResolvedValue(true);
 const p = props({ message: { ...message, drafts: [replyDraft] }, onSendDraft });
 const v = render(viewWithSafety(p, []));
 fireEvent.click(within(screen.getByRole("region", { name: "Active email drafts" })).getByRole("button", { name: "Approve & send" }));
 await waitFor(() => expect(onSendDraft).toHaveBeenCalledWith("reply-1", expect.anything()));
 const sent = props({ message: { ...message, drafts: [] }, onSendDraft });
 v.rerender(viewWithSafety(sent, ["reply-1"]));
 expect(screen.getByText("Sending…")).toBeInTheDocument();
 v.rerender(viewWithSafety(sent, []));
 expect(screen.queryByText("Sending…")).not.toBeInTheDocument();
});
