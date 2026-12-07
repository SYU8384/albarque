import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import en from "@/messages/en.json";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import type { InboxMessageListItem, PendingEmailDraft } from "@/lib/types";
import { EmailMessageCard } from "./email-message-card";
import { EmailFormatEditor } from "./email-format-editor";
import { useInboxShortcuts } from "./use-inbox-shortcuts";

const api = vi.hoisted(() => ({ detail: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageBody: vi.fn().mockResolvedValue(undefined), getEmailMessageDetail: api.detail, saveManualDraft: api.save }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => null }));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));

const message: InboxMessageListItem = { id: "reply-formatting", fromEmail: "teacher@example.com", sender: "Dana Lee <teacher@example.com>", recipients: ["owner@example.com"], subject: "Reply needed", preview: "Can you reply?", attachments: [], receivedAt: "2026-12-06T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } };
const saved: PendingEmailDraft = { id: "saved", provider: "gmail", fromEmail: "owner@example.com", toEmail: "teacher@example.com", subject: "Re: Reply needed", summary: "", suggestedReply: "x", actionItems: [], receivedAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T01:00:00Z", state: "draft", attachments: [] };
let users = 0;

function props(overrides: Partial<ComponentProps<typeof EmailMessageCard>> = {}): ComponentProps<typeof EmailMessageCard> {
  return { userId: `reply-formatting-${++users}`, message, availableLabels: [], forwardSignature: { closingPhrase: "Best", signatureName: "Owner" }, draftingPreferences: normalizeEmailDraftingPreferences({}), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn().mockResolvedValue(true), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), ...overrides };
}
function view(p: ComponentProps<typeof EmailMessageCard>, savedReplies?: unknown[]) {
  const card = <EmailMessageCard {...p} />;
  const transport = savedReplies ? createMemoryTransport({ emailTools: { savedReplies } } as never) : null;
  return render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">{transport ? <ProductTransportProvider transport={transport}>{card}</ProductTransportProvider> : card}</NextIntlClientProvider>);
}
async function openReply() {
  fireEvent.click(screen.getByText("Reply"));
  const composer = await screen.findByRole("group", { name: "Reply composer" });
  return { composer, editor: await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Manual reply for Reply needed" }) };
}
function select(editor: HTMLTextAreaElement, start: number, end: number) { editor.setSelectionRange(start, end); }

beforeEach(() => { vi.clearAllMocks(); api.detail.mockResolvedValue({ ...message, bodyText: message.preview, thread: [] }); api.save.mockResolvedValue({ draft: saved }); });

describe("formatting in the reply composer", () => {
  it("offers the same toolbar as new mail and saves the formatted text with the draft", async () => {
    const p = props(); view(p);
    const { composer, editor } = await openReply();
    const toolbar = within(composer).getByRole("group", { name: "Message formatting" });
    for (const name of ["Bold", "Italic", "Insert link", "Bulleted list", "Numbered list"]) expect(within(toolbar).getByRole("button", { name })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Saved replies" })).toBeInTheDocument();
    fireEvent.change(editor, { target: { value: "Thanks\nSee you" } });
    select(editor, 0, 6);
    fireEvent.click(within(toolbar).getByRole("button", { name: "Bold" }));
    await waitFor(() => expect(editor.value).toBe("**Thanks**\nSee you"));
    select(editor, 11, 18);
    fireEvent.click(within(toolbar).getByRole("button", { name: "Bulleted list" }));
    await waitFor(() => expect(editor.value).toBe("**Thanks**\n- See you"));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ suggestedReply: "**Thanks**\n- See you" })));
  });

  it("previews the formatted reply and keeps the text when switching back", async () => {
    view(props());
    const { composer, editor } = await openReply();
    fireEvent.change(editor, { target: { value: "**Hi** there" } });
    fireEvent.click(within(composer).getByRole("button", { name: "Preview" }));
    const region = await screen.findByRole("region", { name: "Preview" });
    await waitFor(() => expect(region.querySelector("strong")).toHaveTextContent("Hi"));
    fireEvent.click(within(composer).getByRole("button", { name: "Edit message" }));
    expect(await screen.findByRole("textbox", { name: "Manual reply for Reply needed" })).toHaveValue("**Hi** there");
  });

  it("inserts a saved reply at the caret in the editor from the toolbar", async () => {
    const replies = [{ id: "thanks", accountId: null, language: null, name: "Thanks", body: "Thanks {name}, I'll reply by Friday.", position: 0, updatedAt: "2026-12-06T00:00:00Z" }];
    view(props(), replies);
    const { composer, editor } = await openReply();
    fireEvent.change(editor, { target: { value: "Hi,\nBest" } });
    select(editor, 4, 4);
    const menu = within(within(composer).getByRole("group", { name: "Message formatting" })).getByRole("button", { name: "Saved replies" });
    fireEvent.pointerDown(menu); fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Insert saved reply Thanks" }));
    await waitFor(() => expect(editor.value).toContain("Hi,\n"));
    expect(editor.value).toContain("Thanks Dana Lee, I'll reply by Friday.");
    expect(editor.value.endsWith("Best")).toBe(true);
    expect(editor.value.indexOf("Hi,")).toBeLessThan(editor.value.indexOf("Thanks Dana"));
  });
});

describe("formatting in the forward note", () => {
  it("shows the toolbar, applies it to the note and offers saved replies there", async () => {
    view(props());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Forward" }));
    const composer = await screen.findByRole("group", { name: "Forward composer" });
    const note = within(composer).getByRole<HTMLTextAreaElement>("textbox", { name: "Message (optional)" });
    const toolbar = within(composer).getByRole("group", { name: "Message formatting" });
    expect(within(toolbar).getByRole("button", { name: "Saved replies" })).toBeInTheDocument();
    fireEvent.change(note, { target: { value: "FYI" } });
    select(note, 0, 3);
    fireEvent.click(within(toolbar).getByRole("button", { name: "Italic" }));
    await waitFor(() => expect(note.value).toBe("_FYI_"));
  });
});

describe("inbox shortcuts and the editor", () => {
  it("never fire while typing or using the toolbar chords in the editor", () => {
    const handlers = { archive: vi.fn(), next: vi.fn(), previous: vi.fn(), search: vi.fn(), help: vi.fn(), reply: vi.fn() };
    function Harness() {
      useInboxShortcuts(handlers as never, true);
      return <NextIntlClientProvider locale="en" messages={en}><EmailFormatEditor value="" onChange={() => undefined} placeholder="Write" disabled={false} /></NextIntlClientProvider>;
    }
    render(<Harness />);
    const editor = screen.getByRole("textbox", { name: "Message" });
    for (const key of ["e", "j", "k", "r", "/", "?"]) fireEvent.keyDown(editor, { key });
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "e" });
    expect(handlers.archive).toHaveBeenCalledOnce();
  });
});
