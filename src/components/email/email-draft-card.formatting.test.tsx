import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { EmailDraftCard } from "@/components/manager-desk/email-draft-card";
import type { PendingEmailDraft } from "@/lib/types";

const api = vi.hoisted(() => ({ save: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api/email-drafts", () => ({ upsertComposeDraft: api.save, getEmailDraftSnapshot: api.get, getStandaloneDraft: api.get }));
const base: PendingEmailDraft = { id: "10000000-0000-4000-8000-000000000002", ownerId: "owner", accountId: "account", provider: "gmail", draftKind: "reply", fromEmail: "owner@example.com", toEmail: "fixture@example.com", toEmails: ["fixture@example.com"], subject: "Plan", suggestedReply: "Looks good", summary: "Reply", actionItems: [], state: "draft", attachments: [], updatedAt: "v1", receivedAt: "2026-12-06T00:00:00Z" };

function Fixture({ draft, onChange }: { draft: PendingEmailDraft; onChange: (body: string) => void }) {
  const [value, setValue] = useState(draft);
  return <NextIntlClientProvider locale="en" messages={{}}><EmailDraftCard draft={value} onChange={body => { setValue(current => ({ ...current, suggestedReply: body })); onChange(body); }} onSave={vi.fn()} onReject={vi.fn()} onSend={vi.fn()} /></NextIntlClientProvider>;
}
beforeEach(() => { sessionStorage.clear(); vi.clearAllMocks(); api.get.mockResolvedValue(null); api.save.mockResolvedValue({ draft: base }); });

it("lets a saved AI reply draft be formatted before sending", async () => {
  const onChange = vi.fn();
  render(<Fixture draft={base} onChange={onChange} />);
  const toolbar = screen.getByRole("group", { name: "Message formatting" });
  const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply draft for Plan" });
  editor.setSelectionRange(0, 5);
  fireEvent.click(within(toolbar).getByRole("button", { name: "Bold" }));
  await waitFor(() => expect(editor.value).toBe("**Looks** good"));
  expect(onChange).toHaveBeenLastCalledWith("**Looks** good");
});

it("leaves a saved forward draft plain, because its body carries the forwarded message", () => {
  render(<Fixture draft={{ ...base, draftKind: "forward" }} onChange={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Forward message for Plan" })).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Message formatting" })).toBeNull();
});

it("keeps a terminal draft read-only", () => {
  render(<Fixture draft={{ ...base, state: "sent" }} onChange={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Reply draft for Plan" })).toBeDisabled();
  expect(within(screen.getByRole("group", { name: "Message formatting" })).getByRole("button", { name: "Bold" })).toBeDisabled();
});
