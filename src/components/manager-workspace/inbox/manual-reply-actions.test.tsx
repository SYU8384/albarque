import { smtpSenderCheckPendingReason, smtpSenderCheckSubject } from "@/lib/smtp-sender-check";
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { EmailMessageCard } from "./email-message-card";
import { normalizeEmailDraftingPreferences } from "@/lib/email-drafting-preferences";
import type { ComponentProps } from "react";
import type { InboxMessageListItem, PendingEmailDraft } from "@/lib/types";
const api = vi.hoisted(() => ({ detail: vi.fn(), save: vi.fn(), priority: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageBody: vi.fn().mockResolvedValue(undefined), getEmailMessageDetail: api.detail, saveManualDraft: api.save }));
vi.mock("@/lib/api/email-drafts", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/api/email-drafts")>()), upsertComposeDraft: api.priority, uploadDraftAttachment: api.upload }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => null }));
vi.mock("./reply-presentation-editor", () => ({ ReplyPresentationEditor: () => null }));
const message: InboxMessageListItem = { id: "manual-actions", fromEmail: "teacher@example.com", sender: "Teacher", recipients: ["owner@example.com"], subject: "Reply needed", preview: "Can you reply?", attachments: [], receivedAt: "2026-10-26T00:00:00Z", workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [], managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false, triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 } };
const draft: PendingEmailDraft = {
  id: "saved-reply",
  provider: "gmail",
  fromEmail: "owner@example.com",
  toEmail: "teacher@example.com",
  subject: "Re: Reply needed",
  summary: "Manual reply",
  suggestedReply: "My reply.",
  actionItems: [],
  receivedAt: "2026-10-26T00:00:00Z",
  updatedAt: "2026-10-26T01:00:00Z",
  state: "draft",
  attachments: [],
};
function props(overrides: Partial<ComponentProps<typeof EmailMessageCard>> = {}): ComponentProps<typeof EmailMessageCard> {
 return { userId: "manual-actions", message, availableLabels: [], forwardSignature: { closingPhrase: "Best", signatureName: "Owner" }, draftingPreferences: normalizeEmailDraftingPreferences({}), onSaveForwardSignature: vi.fn(), onCommand: vi.fn(), onDraft: vi.fn(), onReviseDraft: vi.fn(), onDraftChange: vi.fn(), onDraftReplyModeChange: vi.fn(), onRejectDraft: vi.fn(), onSaveDraft: vi.fn(), onSendDraft: vi.fn().mockResolvedValue(true), onManualDraftSaved: vi.fn(), onTriageChange: vi.fn(), ...overrides };
}
async function compose(p = props()) {
 render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
 fireEvent.click(screen.getByText("Reply"));
 expect(screen.getByRole("group", { name: "Reply composer" })).toBeInTheDocument();
 const editor = await screen.findByLabelText("Manual reply for Reply needed");
 fireEvent.change(editor, { target: { value: "My reply." } });
 return editor.closest(".om-manual-reply-editor") as HTMLElement;
}
beforeEach(() => { vi.clearAllMocks(); api.detail.mockResolvedValue({ ...message, bodyText: message.preview, thread: [] }); api.save.mockResolvedValue({ draft }); });
it("opens a follow-up draft after a prior reply without sending or generating anything", async () => {
  const p = props({ message: { ...message, workflowState: "waiting", replyState: "sent", triage: { ...message.triage, queue: "waiting" } } });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(screen.getByRole("group", { name: "Reply composer" })).toBeInTheDocument();
  const editor = await screen.findByLabelText("Manual reply for Reply needed");
  fireEvent.change(editor, { target: { value: "Checking on the contract." } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ toEmails: ["teacher@example.com"], suggestedReply: "Checking on the contract." })));
  expect(p.onSendDraft).not.toHaveBeenCalled(); expect(p.onDraft).not.toHaveBeenCalled();
});
it("reuses an existing follow-up draft without replacing its text", () => {
  const p = props({ message: { ...message, workflowState: "waiting", draft, replyState: "draft_ready", triage: { ...message.triage, queue: "waiting" } } });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
  const savedCard = document.getElementById(`email-draft-${draft.id}`)!;
  savedCard.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByRole("button", { name: "Open reply draft" }));
  expect(savedCard.scrollIntoView).toHaveBeenCalled();
  expect(savedCard.querySelector("textarea")).toHaveValue("My reply.");
  expect(screen.queryByLabelText("Manual reply for Reply needed")).not.toBeInTheDocument();
  expect(api.save).not.toHaveBeenCalled(); expect(p.onDraft).not.toHaveBeenCalled(); expect(p.onSendDraft).not.toHaveBeenCalled();
});
it.each(["sending", "delivery_unknown"] as const)("protects a %s draft from another follow-up composer", state => {
  const p = props({ message: { ...message, workflowState: "waiting", draft: { ...draft, state }, replyState: state === "sending" ? "sending" : "delivery_problem", triage: { ...message.triage, queue: "waiting" } } });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
  expect(screen.queryByRole("button", { name: "Write follow-up" })).not.toBeInTheDocument();
  expect(api.save).not.toHaveBeenCalled(); expect(p.onSendDraft).not.toHaveBeenCalled();
});
it("uses matching queue names for single-message moves without starting a reply", async () => {
  const p = props({ onCommand: vi.fn().mockResolvedValue(undefined) });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Adjust status" }));
  expect(screen.queryByRole("menuitem", { name: "Waiting" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "FYI" }));
  await waitFor(() => expect(p.onCommand).toHaveBeenCalledWith("mark_fyi", p.message));
  expect(p.onDraft).not.toHaveBeenCalled();
  expect(p.onSendDraft).not.toHaveBeenCalled();
});
it("puts the compact reader status menu beside the tags under the reply controls", async () => {
  const toolbar = document.createElement("div");
  const p = props({ layout: "pane", compactInboxLayout: true, toolbarTarget: toolbar, onCommand: vi.fn().mockResolvedValue(undefined) });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p}/></NextIntlClientProvider>);

  const reply = screen.getByRole("button", { name: "Reply" });
  const forward = screen.getByRole("button", { name: "Forward" });
  const adjustStatus = screen.getByRole("button", { name: "Adjust status" });
  const header = reply.closest<HTMLElement>(".om-inbox-reader-header")!;
  const tags = within(header).getByLabelText("Triage summary for Reply needed");

  expect(forward.parentElement).toBe(reply.parentElement);
  expect(tags.parentElement).toBe(adjustStatus.closest(".om-email-reader-toolbar"));
  expect(reply.compareDocumentPosition(adjustStatus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(toolbar).getByRole("button", { name: "More" })).toBeEnabled();
  expect(within(toolbar).queryByRole("button", { name: "Adjust status" })).not.toBeInTheDocument();

  fireEvent.click(adjustStatus);
  expect(screen.queryByRole("menuitem", { name: "Waiting" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "FYI" }));
  await waitFor(() => expect(p.onCommand).toHaveBeenCalledWith("mark_fyi", p.message));
});

it("uses the sender address when its display name contains no address", async () => {
 const p = props(); await compose(p);
 expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
 fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
 await waitFor(() => expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ toEmails: ["teacher@example.com"] })));
 expect(p.onSendDraft).not.toHaveBeenCalled();
});
it("sends a manually written reply from the composer after saving the exact version", async () => {
 const p = props(); await compose(p);
 fireEvent.click(screen.getByRole("button", { name: "Send" }));
 await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledWith(draft.id, expect.objectContaining({ suggestedReply: "My reply.", expectedUpdatedAt: draft.updatedAt, toEmails: ["teacher@example.com"] })));
 expect(api.save).toHaveBeenCalledTimes(1);
 expect(screen.queryByLabelText("Manual reply for Reply needed")).not.toBeInTheDocument();
});
it("shows save failures next to the composer actions and keeps the reply", async () => {
 api.save.mockRejectedValue(new Error("Account needs reconnecting."));
 const editor = await compose(props({ message: { ...message, sender: "Teacher <teacher@example.com>" } }));
 fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
 expect(await within(editor).findByRole("alert")).toHaveTextContent("Account needs reconnecting.");
 expect(screen.getByLabelText("Manual reply for Reply needed")).toHaveValue("My reply.");
});
it("does not send if saving fails", async () => {
 api.save.mockRejectedValue(new Error("Could not save."));
 const p = props(); const editor = await compose(p);
 fireEvent.click(screen.getByRole("button", { name: "Send" }));
 expect(await within(editor).findByRole("alert")).toHaveTextContent("Could not save.");
 expect(p.onSendDraft).not.toHaveBeenCalled();
 expect(screen.getByLabelText("Manual reply for Reply needed")).toHaveValue("My reply.");
});
it("keeps the reply when the existing send workflow reports failure", async () => {
 const p = props({ onSendDraft: vi.fn().mockResolvedValue(false) }); const editor = await compose(p);
 fireEvent.click(screen.getByRole("button", { name: "Send" }));
 expect(await within(editor).findByRole("alert")).toHaveTextContent("sending was not confirmed");
 expect(screen.getByLabelText("Manual reply for Reply needed")).toHaveValue("My reply.");
 expect(p.onManualDraftSaved).not.toHaveBeenCalled();
});
it("commits a typed Cc address before sending and blocks duplicate clicks", async () => {
 let finish!: (value: { draft: PendingEmailDraft }) => void;
 api.save.mockReturnValue(new Promise(resolve => { finish = resolve; }));
 const p = props(); await compose(p);
 fireEvent.click(screen.getByRole("button", { name: "Cc" }));
 fireEvent.change(screen.getByRole("combobox", { name: "Cc" }), { target: { value: "colleague@example.com" } });
 const send = screen.getByRole("button", { name: "Send" });
 fireEvent.click(send); fireEvent.click(send);
 expect(api.save).toHaveBeenCalledTimes(1);
 expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ ccEmails: ["colleague@example.com"] }));
 expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
 finish({ draft });
 await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledTimes(1));
});


it("shows the receiving mailbox as From and confirms it when saving", async () => {
  const p = props({ message: { ...message, accountEmail: "work@example.com" } });
  const editor = await compose(p);
  expect(within(editor).getByRole("status")).toHaveTextContent("work@example.com");
  fireEvent.click(within(editor).getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({
    expectedFromEmail: "work@example.com",
  })));
});


it("defaults to the verified inbound alias and sends with the selected override", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({
    fromEmail: "support@example.org",
    senders: ["private@gmail.com", "support@example.org", "team@example.org"],
    smtpIdentityIds: { "team@example.org": "team-smtp" },
  })));
  try {
    const p = props({ message: {
      ...message,
      accountId: "receiving-mailbox",
      accountEmail: "private@gmail.com",
      recipients: ["support@example.org"],
    } });
    api.save.mockResolvedValue({ draft: { ...draft, accountId: "receiving-mailbox", senderEmail: "team@example.org" } });
    const editor = await compose(p);
    const from = await within(editor).findByRole("combobox", { name: "From" });
    expect(from).toHaveValue("support@example.org");
    fireEvent.change(from, { target: { value: "team@example.org" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledWith(draft.id, expect.objectContaining({
      expectedUpdatedAt: draft.updatedAt,
    })));
    expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({
      fromEmail: "team@example.org",
      expectedFromEmail: "team@example.org",
      smtpIdentityId: "team-smtp",
    }));
  } finally {
    vi.unstubAllGlobals();
  }
});


it("saves high priority before sending the reply", async () => {
  const p = props();
  api.priority.mockResolvedValue({ draft: { ...draft, highPriority: true, updatedAt: "2026-10-26T02:00:00Z" } });
  await compose(p);
  fireEvent.click(screen.getByRole("checkbox", { name: "High priority" }));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(api.priority).toHaveBeenCalledWith(draft.id, { highPriority: true, expectedUpdatedAt: draft.updatedAt }));
  await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledWith(draft.id, expect.objectContaining({ expectedUpdatedAt: "2026-10-26T02:00:00Z" })));
});

it("keeps the reply window open during Draft with Manager, shows ephemeral status and instructions, and populates the draft inline", async () => {
  let resolveDraft!: (value: { ok: true; draft: PendingEmailDraft }) => void;
  const onDraft = vi.fn(() => new Promise<{ ok: true; draft: PendingEmailDraft }>(resolve => { resolveDraft = resolve; }));
  const p = props({ managerName: "Mina", onDraft });
  const { rerender } = render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} /></NextIntlClientProvider>);

  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  fireEvent.click(screen.getByRole("button", { name: "Draft with Mina" }));

  const composer = screen.getByRole("group", { name: "Reply composer" });
  expect(composer).toBeInTheDocument();
  expect(within(composer).getByText("Mina is drafting a reply…")).toBeInTheDocument();
  expect(within(composer).getByLabelText("Drafting instructions for Reply needed")).toBeInTheDocument();
  expect(within(composer).getByLabelText("Manual reply for Reply needed")).toHaveAttribute("placeholder", "Mina is drafting your reply…");

  const generated: PendingEmailDraft = {
    ...draft,
    id: "draft-inline",
    summary: "Email draft needs review: Confirm contract.\nShort reply summary.",
    suggestedReply: "Hi Teacher,\n\nProfessor Morita's contract was reduced to 4 hours 10 minutes.",
  };
  resolveDraft({ ok: true, draft: generated });

  await waitFor(() => expect(within(composer).getByLabelText("Manual reply for Reply needed")).toHaveValue(generated.suggestedReply));
  expect(within(composer).queryByText("Mina is drafting a reply…")).not.toBeInTheDocument();
  expect(within(composer).getByText("Email draft needs review: Confirm contract.")).toBeInTheDocument();

  rerender(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...p} message={{ ...message, draft: generated }} /></NextIntlClientProvider>);
  expect(screen.getByRole("group", { name: "Reply composer" })).toBeInTheDocument();
  expect(screen.queryByLabelText(`Reply draft for ${generated.subject}`)).not.toBeInTheDocument();

  fireEvent.change(within(composer).getByLabelText("Drafting instructions for Reply needed"), { target: { value: "Also mention Dec 1 start" } });
  onDraft.mockResolvedValueOnce({ ok: true, draft: { ...generated, updatedAt: "2026-10-26T02:00:00Z", suggestedReply: "Updated with Dec 1." } });
  fireEvent.click(within(composer).getByRole("button", { name: "Draft with Mina" }));
  await waitFor(() => expect(onDraft).toHaveBeenLastCalledWith("Also mention Dec 1 start", expect.any(AbortSignal)));
  await waitFor(() => expect(within(composer).getByLabelText("Manual reply for Reply needed")).toHaveValue("Updated with Dec 1."));
});

it("shows ephemeral revising text and optional revision instructions after clicking Revise with Manager", async () => {
  let resolveRevise!: (value: Response) => void;
  const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { instructions?: string };
    if (body.instructions) {
      return Promise.resolve(Response.json({ revision: "Polite version." }));
    }
    return new Promise<Response>(resolve => { resolveRevise = resolve; });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    const p = props({ managerName: "Mina" });
    const editor = await compose(p);
    fireEvent.click(within(editor).getByRole("button", { name: "Revise with Mina" }));
    expect(within(editor).getByText("Mina is revising your draft…")).toBeInTheDocument();
    const instructionsInput = within(editor).getByLabelText("Revision instructions");
    expect(instructionsInput).toBeInTheDocument();

    resolveRevise(Response.json({ revision: "First revision." }));
    expect(await within(editor).findByText("First revision.")).toBeInTheDocument();

    fireEvent.change(instructionsInput, { target: { value: "Make it polite" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Revise with Mina" }));
    expect(await within(editor).findByText("Polite version.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/email/revise", expect.objectContaining({
      body: JSON.stringify({ text: "My reply.", instructions: "Make it polite" }),
    }));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uploads pasted images and dropped files before sending an attachment-only reply", async () => {
  const p = props();
  const composer = await compose(p);
  const body = within(composer).getByLabelText("Manual reply for Reply needed");
  fireEvent.change(body, { target: { value: "" } });
  const image = new File(["pixels"], "screenshot.png", { type: "image/png" });
  const documentFile = new File(["notes"], "notes.txt", { type: "text/plain" });
  fireEvent.paste(body, { clipboardData: { files: [], items: [{ kind: "file", getAsFile: () => image }] } });
  fireEvent.drop(body, { dataTransfer: { files: [documentFile], types: ["Files"] } });
  expect(within(composer).getByText(image.name)).toBeVisible();
  expect(within(composer).getByText(documentFile.name)).toBeVisible();
  api.save.mockResolvedValue({ draft: { ...draft, suggestedReply: "" } });
  api.upload.mockImplementation(async (_id, file: File) => {
    expect(p.onSendDraft).not.toHaveBeenCalled();
    return { id: file.name, filename: file.name, contentType: file.type, size: file.size };
  });
  fireEvent.click(within(composer).getByRole("button", { name: "Send" }));
  await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledTimes(1));
  expect(api.save).toHaveBeenCalledWith(message.id, expect.objectContaining({ suggestedReply: "", hasAttachments: true }));
  expect(api.upload.mock.calls).toEqual([[draft.id, image], [draft.id, documentFile]]);
});

it("keeps the failed file for retry without re-uploading the successful file", async () => {
  const p = props();
  const composer = await compose(p);
  const first = new File(["first"], "first.txt");
  const second = new File(["second"], "second.txt");
  const attachment = { id: "first", filename: first.name, contentType: "text/plain" };
  api.upload.mockResolvedValueOnce(attachment).mockRejectedValueOnce(new Error("Upload failed"));
  fireEvent.change(within(composer).getByLabelText("Attach files"), { target: { files: [first, second] } });
  fireEvent.click(within(composer).getByRole("button", { name: "Send" }));
  expect(await within(composer).findByText("Upload failed")).toBeVisible();
  expect(p.onSendDraft).not.toHaveBeenCalled();
  expect(within(composer).getByText(first.name)).toBeVisible();
  expect(within(composer).getByText(second.name)).toBeVisible();
  api.save.mockResolvedValue({ draft: { ...draft, attachments: [attachment] } });
  api.upload.mockResolvedValueOnce({ id: "second", filename: second.name, contentType: "text/plain" });
  fireEvent.click(within(composer).getByRole("button", { name: "Send" }));
  await waitFor(() => expect(p.onSendDraft).toHaveBeenCalledTimes(1));
  expect(api.upload.mock.calls).toEqual([[draft.id, first], [draft.id, second], [draft.id, second]]);
});

it("archives an SMTP sender check only when the reader confirms delivery", async () => {
  const check: InboxMessageListItem = {
    ...message, subject: smtpSenderCheckSubject, recommendedAction: "review",
    triage: { ...message.triage, queue: "review", reason: smtpSenderCheckPendingReason },
  };
  const onCommand = vi.fn().mockResolvedValue({
    ...check, workflowState: "done", triage: { ...check.triage, disposition: "archived" },
  });
  render(<NextIntlClientProvider locale="en" messages={en}><EmailMessageCard {...props({ message: check, layout: "pane", onCommand })}/></NextIntlClientProvider>);
  const confirm = screen.getByRole("button", { name: "Confirm delivery" });
  expect(onCommand).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(onCommand).toHaveBeenCalledWith("archive", check, true));
  expect(screen.queryByRole("button", { name: "Confirm delivery" })).not.toBeInTheDocument();
});
