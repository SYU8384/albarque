import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { EmailMessageCard } from "./email-message-card";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import type { ComponentProps } from "react";
import type { ConversationMessageAction } from "@/components/email/EmailConversationReader";
import type { EmailConversationMessage, InboxMessageListItem, PendingEmailDraft } from "@/lib/types";

const api = vi.hoisted(() => ({ detail: vi.fn(), save: vi.fn(), forward: vi.fn() }));
vi.mock("@/lib/api/email-messages", () => ({
  getEmailMessageBody: vi.fn().mockResolvedValue(undefined),
  getEmailMessageDetail: api.detail,
  saveManualDraft: api.save,
  saveForwardDraft: api.forward,
}));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));

const earlier: EmailConversationMessage = {
  id: "earlier", kind: "inbound", source: "stored", fromLabel: "Mina", fromEmail: "mina@example.com",
  toEmails: ["owner@example.com", "bob@example.com"], ccEmails: ["carol@example.com"], subject: "Workshop dates",
  occurredAt: "2026-10-20T09:00:00Z", bodyText: "Can everyone do Friday?",
};
const quote: EmailConversationMessage = {
  ...earlier, id: "quote:earlier:quoted-1", source: "quoted", quotedInId: "earlier", fromLabel: "Ken", fromEmail: "ken@example.com",
  occurredAt: "", dateLabel: "Oct 19, 2026, 8:00 AM", bodyText: "Please share your availability.",
};
// The reader is exercised in its own tests; here it only raises the actions the card handles.
vi.mock("@/components/email/EmailConversationReader", () => ({
  EmailConversationReader: ({ onMessageAction }: { onMessageAction?: (action: ConversationMessageAction) => void }) => onMessageAction ? (
    <div>
      <button type="button" onClick={() => onMessageAction({ kind: "reply", message: earlier })}>row-reply</button>
      <button type="button" onClick={() => onMessageAction({ kind: "reply_all", message: earlier })}>row-reply-all</button>
      <button type="button" onClick={() => onMessageAction({ kind: "forward", message: earlier })}>row-forward</button>
      <button type="button" onClick={() => onMessageAction({ kind: "reply", message: earlier, quote })}>row-quote</button>
    </div>
  ) : null,
}));

const message: InboxMessageListItem = { id: "current", fromEmail: "teacher@example.com", sender: "Teacher", recipients: ["owner@example.com", "colleague@example.com"], subject: "Workshop dates", preview: "Friday works.", attachments: [], receivedAt: "2026-10-26T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } };
const draft: PendingEmailDraft = {
  id: "earlier-reply", provider: "gmail", fromEmail: "owner@example.com", toEmail: "mina@example.com", subject: "Re: Workshop dates",
  summary: "Manual reply", suggestedReply: "Friday is fine.", actionItems: [], receivedAt: "2026-10-26T00:00:00Z", updatedAt: "2026-10-26T01:00:00Z", state: "draft", attachments: [],
};
function props(overrides: Partial<ComponentProps<typeof EmailMessageCard>> = {}): ComponentProps<typeof EmailMessageCard> {
  return { userId: "earlier-reply", message, layout: "pane", replyExcludedEmails: ["owner@example.com"], availableLabels: [], forwardSignature: { closingPhrase: "Best", signatureName: "Owner" }, draftingPreferences: normalizeEmailDraftingPreferences({}), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn().mockResolvedValue(true), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), ...overrides };
}
function renderCard(p = props()) {
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} /></NextIntlClientProvider>);
  return p;
}
function composer() {
  return screen.getByRole("group", { name: "Reply composer" });
}
beforeEach(() => {
  vi.clearAllMocks();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  api.detail.mockResolvedValue({ ...message, bodyText: message.preview, thread: [] });
  api.save.mockResolvedValue({ draft });
  api.forward.mockResolvedValue({ ...draft, id: "earlier-forward" });
});

it("saves a reply to an earlier email against that email, not the open message", async () => {
  const p = renderCard();
  fireEvent.click(await screen.findByText("row-reply"));
  const editor = composer();
  expect(editor.querySelector(".om-compose-target")).toHaveTextContent("Replying to Mina");
  expect(within(editor).getByLabelText("Reply subject")).toHaveValue("Re: Workshop dates");
  expect(within(editor).getByTitle("Mina <mina@example.com>")).toBeInTheDocument();
  fireEvent.change(within(editor).getByLabelText("Manual reply for Workshop dates"), { target: { value: "Friday is fine." } });
  fireEvent.click(within(editor).getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith("earlier", expect.objectContaining({
    suggestedReply: "Friday is fine.", toEmails: ["mina@example.com"], replyMode: "sender_only",
  })));
  // The draft belongs to the earlier email, so it is not merged into this message's drafts.
  expect(p.onManualDraftSaved).not.toHaveBeenCalled();
});

it("reply all to an earlier email copies that email's other participants", async () => {
  renderCard();
  fireEvent.click(await screen.findByText("row-reply-all"));
  const editor = composer();
  expect(within(editor).getByRole("radio", { name: "Reply all" })).toBeChecked();
  expect(within(editor).getByTitle("bob@example.com")).toBeInTheDocument();
  expect(within(editor).getByTitle("carol@example.com")).toBeInTheDocument();
  expect(within(editor).queryByTitle("owner@example.com")).not.toBeInTheDocument();
  expect(within(editor).getByText("Reply all goes to 3 people.")).toBeInTheDocument();
  fireEvent.change(within(editor).getByLabelText("Manual reply for Workshop dates"), { target: { value: "Friday is fine." } });
  fireEvent.click(within(editor).getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith("earlier", expect.objectContaining({
    toEmails: ["mina@example.com"], ccEmails: ["bob@example.com", "carol@example.com"], replyMode: "reply_all",
  })));
});

it("prefills a quoted excerpt and clears the target back to the open message", async () => {
  renderCard();
  fireEvent.click(await screen.findByText("row-quote"));
  const editor = composer();
  expect(within(editor).getByLabelText("Manual reply for Workshop dates")).toHaveValue(
    "\n\nOn Oct 19, 2026, 8:00 AM, Ken wrote:\n> Please share your availability.",
  );
  fireEvent.click(within(editor).getByRole("button", { name: "Reply to the current message instead" }));
  expect(within(composer()).queryByText(/Replying to/)).not.toBeInTheDocument();
  expect(within(composer()).getByTitle("Teacher <teacher@example.com>")).toBeInTheDocument();
  // Text typed or quoted so far is kept when the target changes.
  expect(within(composer()).getByLabelText("Manual reply for Workshop dates")).toHaveValue(
    "\n\nOn Oct 19, 2026, 8:00 AM, Ken wrote:\n> Please share your availability.",
  );
});

it("forwards an earlier email and keeps typed text when switching from reply", async () => {
  renderCard();
  fireEvent.click(await screen.findByText("row-reply"));
  fireEvent.change(within(composer()).getByLabelText("Manual reply for Workshop dates"), { target: { value: "FYI below." } });
  fireEvent.click(within(composer()).getByRole("radio", { name: "Forward" }));
  const forward = screen.getByRole("group", { name: "Forward composer" });
  expect(within(forward).getByRole("status")).toHaveTextContent("Forwarding Mina");
  expect(within(forward).getByDisplayValue("FYI below.")).toBeInTheDocument();
  expect(within(forward).getByLabelText("Forwarded email content")).toHaveTextContent("From: Mina <mina@example.com>");
  fireEvent.click(within(forward).getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(api.forward).toHaveBeenCalledWith("earlier", expect.objectContaining({ note: "FYI below." })));
});

it("puts Reply all between Reply and Forward and hides it with no other participants", async () => {
  renderCard(props({ compactInboxLayout: true, toolbarTarget: document.createElement("div") }));
  const reply = screen.getByRole("button", { name: "Reply" });
  const replyAll = screen.getByRole("button", { name: "Reply all" });
  const forward = screen.getByRole("button", { name: "Forward" });
  expect(replyAll.previousElementSibling).toBe(reply);
  expect(replyAll.nextElementSibling).toBe(forward);
  fireEvent.click(replyAll);
  expect(within(composer()).getByRole("radio", { name: "Reply all" })).toBeChecked();
  expect(within(composer()).getByTitle("colleague@example.com")).toBeInTheDocument();
  // Header Reply switches the open reply-all composer back to sender only.
  fireEvent.click(reply);
  expect(within(composer()).getByRole("radio", { name: "Reply" })).toBeChecked();
});

it("hides header Reply all when the sender is the only other participant", () => {
  renderCard(props({ message: { ...message, recipients: ["owner@example.com"] } }));
  expect(screen.getByRole("button", { name: "Reply" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reply all" })).not.toBeInTheDocument();
});
