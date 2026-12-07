import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { EmailDraftCard } from "@/components/manager-desk/email-draft-card";
import type { PendingEmailDraft } from "@/lib/types";
const api = vi.hoisted(() => ({ save: vi.fn(), get: vi.fn(), approve: vi.fn() }));
vi.mock("@/lib/api/email-drafts", () => ({ upsertComposeDraft: api.save, getEmailDraftSnapshot: api.get, getStandaloneDraft: api.get }));
const draft: PendingEmailDraft = { id: "10000000-0000-4000-8000-000000000001", ownerId: "owner", accountId: "account", provider: "gmail", draftKind: "reply", fromEmail: "owner@example.com", toEmail: "fixture@example.com", toEmails: ["fixture@example.com"], subject: "Subject", suggestedReply: "Original body", summary: "Reply", actionItems: [], state: "draft", attachments: [], updatedAt: "v1", receivedAt: "2026-11-01T00:00:00Z" };
function Fixture() {
  const [value, setValue] = useState(draft);
  return <NextIntlClientProvider locale="en" messages={{}}><EmailDraftCard draft={value} onChange={body => setValue(current => ({ ...current, suggestedReply: body }))} onSave={vi.fn()} onReject={vi.fn()} onSend={api.approve} /></NextIntlClientProvider>;
}
beforeEach(() => { vi.useFakeTimers(); sessionStorage.clear(); vi.clearAllMocks(); api.get.mockResolvedValue(null); api.save.mockResolvedValue({ draft: { ...draft, suggestedReply: "Reviewed body", updatedAt: "v2" } }); });
afterEach(() => vi.useRealTimers());
it("autosaves reply text and passes its acknowledged version to approval", async () => {
  render(<Fixture />);
  fireEvent.change(screen.getByLabelText("Reply draft for Subject"), { target: { value: "Reviewed body" } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.save).toHaveBeenCalledWith(draft.id, { suggestedReply: "Reviewed body", expectedUpdatedAt: "v1", expectedOwnerId: "owner" });
  expect(screen.getByLabelText("Reply draft for Subject")).toHaveValue("Reviewed body");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve & send" })); });
  expect(api.approve).toHaveBeenCalledWith(expect.objectContaining({ expectedUpdatedAt: "v2", suggestedReply: "Reviewed body" }));
});
it("restores unacknowledged reply text while preserving the server version boundary", async () => {
  sessionStorage.setItem(`om-mail-compose:owner:${draft.id}`, JSON.stringify({ ownerId: "owner", slot: draft.id, clientId: draft.id, draftId: draft.id, version: "v1", snapshot: { accountId: "account", toEmails: draft.toEmails, ccEmails: [], bccEmails: [], subject: "Subject", body: "Recovered reply", composeSignature: { closingPhrase: "", signatureName: "" } } }));
  api.get.mockResolvedValue(draft);
  api.save.mockResolvedValue({ draft: { ...draft, suggestedReply: "Recovered reply", updatedAt: "v2" } });
  render(<Fixture />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Restore edits" })); });
  expect(screen.getByLabelText("Reply draft for Subject")).toHaveValue("Recovered reply");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.save).toHaveBeenCalledWith(draft.id, expect.objectContaining({ suggestedReply: "Recovered reply", expectedUpdatedAt: "v1" }));
  expect(api.approve).not.toHaveBeenCalled();
});
it("retains local reply edits when a remote refresh changes the draft and refuses to adopt its version silently", async () => {
  const card = (value: PendingEmailDraft) => <NextIntlClientProvider locale="en" messages={{}}><EmailDraftCard draft={value} onChange={vi.fn()} onSave={vi.fn()} onReject={vi.fn()} onSend={api.approve} /></NextIntlClientProvider>;
  const view = render(card(draft));
  fireEvent.change(screen.getByLabelText("Reply draft for Subject"), { target: { value: "Reviewed body" } });
  const remote = { ...draft, suggestedReply: "Other client edit", updatedAt: "v3" };
  api.save.mockRejectedValue(new Error("Draft changed")); api.get.mockResolvedValue(remote);
  view.rerender(card(remote));
  expect(screen.getByLabelText("Reply draft for Subject")).toHaveValue("Reviewed body");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.save).toHaveBeenCalledWith(draft.id, expect.objectContaining({ suggestedReply: "Reviewed body", expectedUpdatedAt: "v1" }));
  expect(screen.getByText(/Save failed; your edits are retained/)).toBeInTheDocument();
  expect(screen.getByLabelText("Reply draft for Subject")).toHaveValue("Reviewed body");
  expect(api.approve).not.toHaveBeenCalled();
});
