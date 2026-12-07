import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { EmailMessageCard } from "./email-message-card";
import { ToastProvider } from "@/components/primitives/Toast";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import type { ComponentProps } from "react";
import type { InboxMessageListItem } from "@/lib/types";
const api = vi.hoisted(() => ({ detail: vi.fn() }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageBody: vi.fn().mockResolvedValue(undefined), getEmailMessageDetail: api.detail, saveManualDraft: vi.fn() }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => null }));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));

const triage = { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } as const;
const message: InboxMessageListItem = { id: "noisy", fromEmail: "list@example.com", sender: "List <list@example.com>", recipients: ["owner@example.com"], subject: "Noisy thread", preview: "Another reply", attachments: [], receivedAt: "2026-12-06T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { ...triage, labels: [], suggestedLabels: [], dismissedLabels: [], flags: [], userLockedFields: [] } };

function props(overrides: Partial<ComponentProps<typeof EmailMessageCard>> = {}): ComponentProps<typeof EmailMessageCard> {
  return { userId: "mute-test", message, availableLabels: [], forwardSignature: { closingPhrase: "Best,", signatureName: "Name" }, draftingPreferences: normalizeEmailDraftingPreferences({ closingPhrase: "Best,", signatureName: "Name" }), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn(), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), ...overrides };
}
function pane(overrides: Partial<ComponentProps<typeof EmailMessageCard>>) {
  const toolbar = document.createElement("div");
  document.body.append(toolbar);
  const view = render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...props({ layout: "pane", toolbarTarget: toolbar, onSnooze: vi.fn(), ...overrides })} /></NextIntlClientProvider>);
  return { cleanup: () => { view.unmount(); toolbar.remove(); } };
}
const menuItems = (name: "Mark" | "More") => {
  fireEvent.click(screen.getByRole("button", { name }));
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  return items;
};
const moreItems = () => menuItems("More");
const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

beforeEach(() => {
  clearClientResourceCacheForUser("mute-test");
  vi.clearAllMocks();
  api.detail.mockResolvedValue({ ...message, bodyText: message.preview, thread: [] });
});

it("offers Mute in the More menu, not in Mark, and mutes the conversation", async () => {
  const onMute = vi.fn().mockResolvedValue(undefined);
  const view = pane({ onMute });
  expect(menuItems("Mark")).not.toContain("Mute");
  openMore();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())).toContain("Mute");
  fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
  await waitFor(() => expect(onMute).toHaveBeenCalledExactlyOnceWith(true));
  view.cleanup();
});

it("offers Unmute instead of Snooze for a muted conversation", async () => {
  const onMute = vi.fn().mockResolvedValue(undefined);
  const view = pane({ onMute, message: { ...message, mutedAt: "2026-12-05T00:00:00Z", triage: { ...message.triage, disposition: "archived" } } });
  expect(menuItems("Mark")).not.toContain("Snooze…");
  openMore();
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent?.trim());
  expect(items).toContain("Unmute");
  expect(items).not.toContain("Mute");
  fireEvent.click(screen.getByRole("menuitem", { name: "Unmute" }));
  await waitFor(() => expect(onMute).toHaveBeenCalledExactlyOnceWith(false));
  view.cleanup();
});

it("offers Mute for an archived conversation but not for spam, and hides it without a handler", () => {
  let view = pane({ onMute: vi.fn(), message: { ...message, triage: { ...message.triage, disposition: "archived" } } });
  expect(moreItems()).toContain("Mute");
  view.cleanup();
  view = pane({ onMute: vi.fn(), message: { ...message, triage: { ...message.triage, disposition: "spam" } } });
  expect(moreItems()).not.toContain("Mute");
  view.cleanup();
  view = pane({});
  expect(moreItems()).not.toContain("Mute");
  view.cleanup();
});

it("offers Undo after Mute, which unmutes and returns the conversation to its Inbox status", async () => {
  const onMute = vi.fn(async (muted: boolean) => muted ? undefined : { ...message, updatedAt: "after-unmute" });
  const onTriageChange = vi.fn().mockResolvedValue(undefined);
  const toolbar = document.createElement("div");
  document.body.append(toolbar);
  const view = render(<NextIntlClientProvider locale="en" messages={en}><ToastProvider>
    <EmailMessageCard {...props({ layout: "pane", toolbarTarget: toolbar, onSnooze: vi.fn(), onMute, onTriageChange })} />
  </ToastProvider></NextIntlClientProvider>);
  openMore();
  fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onTriageChange).toHaveBeenCalledOnce());
  expect(onMute.mock.calls).toEqual([[true], [false]]);
  expect(onTriageChange).toHaveBeenCalledWith(expect.objectContaining({ disposition: "inbox", queue: "needs_reply", expectedUpdatedAt: "after-unmute" }));
  view.unmount();
  toolbar.remove();
});

it("marks a Needs action conversation done from the reading pane, with Undo", async () => {
  const onCommand = vi.fn().mockResolvedValue({ ...message, updatedAt: "2026-12-06T01:00:00Z", triage: { ...message.triage, disposition: "archived" } });
  const onTriageChange = vi.fn().mockResolvedValue(undefined);
  const toolbar = document.createElement("div");
  document.body.append(toolbar);
  const view = render(<NextIntlClientProvider locale="en" messages={en}><ToastProvider><EmailMessageCard {...props({ layout: "pane", toolbarTarget: toolbar, onCommand, onTriageChange })} /></ToastProvider></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Mark done and archive" }));
  await waitFor(() => expect(onCommand).toHaveBeenCalledWith("archive", expect.objectContaining({ id: "noisy" })));
  expect(await screen.findByText("Marked done and archived.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onTriageChange).toHaveBeenCalledWith(expect.objectContaining({ queue: "needs_reply", disposition: "inbox", expectedUpdatedAt: "2026-12-06T01:00:00Z" })));
  view.unmount(); toolbar.remove();
});

it("offers Done only while the conversation needs action", () => {
  const view = pane({ message: { ...message, triage: { ...message.triage, queue: "fyi" } } });
  expect(screen.queryByRole("button", { name: "Mark done and archive" })).toBeNull();
  view.cleanup();
});
