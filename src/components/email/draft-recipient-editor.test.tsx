import { createRef, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, afterEach } from "vitest";
vi.mock(import("next-intl"), async (importOriginal) => ({ ...(await importOriginal()), useLocale: () => "en" }));
import { DraftRecipientEditor, type DraftRecipientEditorHandle } from "./draft-recipient-editor";
import { EmailDraftCard } from "@/components/manager-desk/email-draft-card";
import type { PendingEmailDraft } from "@/lib/types";

const draft: PendingEmailDraft = {
  id: "draft-1", provider: "gmail", draftKind: "reply", fromEmail: "sender@example.com", senderEmail: "self@example.com",
  toEmail: "sender@example.com", ccEmails: ["office@example.com"], bccEmails: [], replyMode: "reply_all",
  replyRecipients: { toEmails: ["sender@example.com"], ccEmails: ["office@example.com"] },
  subject: "Application", summary: "Reply", suggestedReply: "Thank you.", actionItems: [], state: "draft", attachments: [],
  receivedAt: "2026-10-13T01:00:00Z", updatedAt: "2026-10-13T02:00:00Z"
};
afterEach(() => vi.unstubAllGlobals());
function renderCard(node: ReactNode) { return render(<NextIntlClientProvider locale="en" messages={en}>{node}</NextIntlClientProvider>); }
function editor(next = draft, disabled = false) {
  const ref = createRef<DraftRecipientEditorHandle>();
  render(<DraftRecipientEditor draft={next} disabled={disabled} ref={ref} />);
  return ref;
}
describe("draft recipients", () => {
  it("loads older To values and expands saved Cc/Bcc", () => {
    const ref = editor({ ...draft, toEmails: [], bccEmails: ["private@example.com"] });
    expect(screen.getByRole("button", { name: "Remove sender@example.com" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Cc" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Bcc" })).toBeInTheDocument();
    expect(ref.current?.snapshot()).toMatchObject({ toEmails: ["sender@example.com"], ccEmails: ["office@example.com"], bccEmails: ["private@example.com"] });
  });
  it("shows known names in draft review and submits the underlying addresses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      recipients: [
        { email: "sender@example.com", displayName: "Original Sender" },
        { email: "office@example.com", displayName: "Department Office" },
        { email: "second@example.com", displayName: "Second Contact" },
      ],
    }), { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const ref = editor({ ...draft, ownerId: "recipient-review-owner", accountId: "work" });
    expect(await screen.findByRole("button", { name: "Remove Original Sender" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Department Office" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("accountId=work"), expect.anything());
    await user.click(screen.getByRole("combobox", { name: "To" }));
    await user.paste("SECOND@example.com third@example.com");
    expect(screen.getByTitle("Second Contact <second@example.com>")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove third@example.com" })).toBeInTheDocument();
    expect(ref.current?.snapshot()).toMatchObject({
      toEmails: ["sender@example.com", "second@example.com", "third@example.com"],
      ccEmails: ["office@example.com"],
    });
  });
  it("flushes valid unfinished addresses and chooses custom mode", async () => {
    const user = userEvent.setup(); const ref = editor();
    await user.type(screen.getByRole("combobox", { name: "To" }), "second@example.com");
    let snapshot; act(() => { snapshot = ref.current?.snapshot(); });
    expect(snapshot).toMatchObject({ toEmails: ["sender@example.com", "second@example.com"], replyMode: "custom" });
  });
  it("adds and removes Cc/Bcc with keyboard entry and deduplicates pasted lists", async () => {
    const user = userEvent.setup(); const ref = editor();
    await user.click(screen.getByRole("button", { name: "Bcc" }));
    await user.type(screen.getByRole("combobox", { name: "Bcc" }), "private@example.com{Enter}");
    await user.click(screen.getByRole("button", { name: "Remove office@example.com" }));
    await user.click(screen.getByRole("combobox", { name: "To" }));
    await user.paste("second@example.com; SECOND@example.com; third@example.com");
    let snapshot; act(() => { snapshot = ref.current?.snapshot(); });
    expect(snapshot).toMatchObject({ toEmails: ["sender@example.com", "second@example.com", "third@example.com"], ccEmails: [], bccEmails: ["private@example.com"], replyMode: "custom" });
  });
  it("preserves invalid input and blocks snapshots", async () => {
    const user = userEvent.setup(); const ref = editor();
    await user.type(screen.getByRole("combobox", { name: "To" }), "broken-address");
    act(() => { expect(() => ref.current?.snapshot()).toThrow("Invalid To"); });
    expect(screen.getByRole("combobox", { name: "To" })).toHaveValue("broken-address");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid To");
  });
  it("resets custom recipients with shortcuts and never restores original Bcc", async () => {
    const user = userEvent.setup(); const ref = editor({ ...draft, toEmails: ["custom@example.com"], bccEmails: ["added@example.com"], replyMode: "custom" });
    await user.click(screen.getByRole("button", { name: "Sender only" }));
    expect(ref.current?.snapshot()).toMatchObject({ toEmails: ["sender@example.com"], ccEmails: [], bccEmails: [], replyMode: "sender_only" });
    await user.click(screen.getByRole("button", { name: "Reply all" }));
    expect(ref.current?.snapshot()).toMatchObject({ toEmails: ["sender@example.com"], ccEmails: ["office@example.com"], bccEmails: [], replyMode: "reply_all" });
  });
  it("disables recipient controls", () => {
    editor(draft, true);
    expect(screen.getByRole("combobox", { name: "To" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove sender@example.com" })).toBeDisabled();
  });
  it("passes the final To/Cc/Bcc and version to approval, including uncommitted text", async () => {
    const user = userEvent.setup(); const onSend = vi.fn();
    renderCard(<EmailDraftCard draft={draft} onChange={vi.fn()} onReject={vi.fn()} onSave={vi.fn()} onSend={onSend} />);
    await user.type(screen.getByRole("combobox", { name: "To" }), "second@example.com");
    await user.click(screen.getByRole("button", { name: "Approve & send" }));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ toEmails: ["sender@example.com", "second@example.com"], ccEmails: ["office@example.com"], bccEmails: [], replyMode: "custom", expectedUpdatedAt: draft.updatedAt }));
  });
  it("blocks approval without To and retains local edits after save failures", async () => {
    const user = userEvent.setup(); const onSend = vi.fn(); const onSave = vi.fn().mockRejectedValue(new Error("Draft changed"));
    renderCard(<EmailDraftCard draft={draft} onChange={vi.fn()} onReject={vi.fn()} onSave={onSave} onSend={onSend} />);
    await user.click(screen.getByRole("button", { name: "Remove sender@example.com" }));
    await user.click(screen.getByRole("button", { name: "Approve & send" }));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("To recipient is required");
    await user.type(screen.getByRole("combobox", { name: "To" }), "replacement@example.com{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Draft changed");
    expect(screen.getByRole("button", { name: "Remove replacement@example.com" })).toBeInTheDocument();
  });
  it("uses the saved version for revision and lets users retry after a model failure", async () => {
    const user = userEvent.setup(); const onRequestChanges = vi.fn().mockRejectedValue(new Error("Model unavailable"));
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ draft: { updatedAt: "saved-version" } }), { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    renderCard(<EmailDraftCard draft={draft} onChange={vi.fn()} onReject={vi.fn()} onSave={vi.fn()} onSend={vi.fn()} onRequestChanges={onRequestChanges} />);
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    await user.type(screen.getByRole("textbox", { name: "Revision feedback for Application" }), "Shorten");
    await user.click(screen.getByRole("button", { name: "Regenerate draft" }));
    expect(await screen.findByText("Model unavailable")).toBeInTheDocument();
    expect(onRequestChanges).toHaveBeenCalledWith("Shorten", "Thank you.", "saved-version");
    await user.click(screen.getByRole("button", { name: "Regenerate draft" }));
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second.expectedUpdatedAt).toBe("saved-version");
  });
});
