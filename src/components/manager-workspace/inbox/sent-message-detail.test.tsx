import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PendingEmailDraft } from "@/lib/types";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
const conversation = vi.hoisted(() => vi.fn(() => null));
vi.mock("@/components/email/SentConversationStatus", () => ({ SentConversationStatus: conversation }));
import { SentMessageDetail } from "./compose";

const message = {
  id: "mailbox-sent:msg-1", origin: "mailbox", provider: "outlook", draftKind: "new", fromEmail: "me@example.com",
  toEmail: "friend@example.com", toEmails: ["friend@example.com"], subject: "Lunch", summary: "", suggestedReply: "See you.",
  actionItems: [], state: "sent", attachments: [], receivedAt: "2026-11-11T09:00:00Z", sentAt: "2026-11-11T09:00:00Z", updatedAt: "2026-11-11T09:00:00Z",
} as PendingEmailDraft;

it("shows mail sent from another app without Albarque delivery tracking", () => {
  render(<SentMessageDetail message={message} userId="user-1" />);
  expect(screen.getByText("Sent from your mailbox")).toBeInTheDocument();
  expect(screen.queryByText("Accepted by provider")).toBeNull();
  expect(conversation).not.toHaveBeenCalled();
});

it("keeps conversation tracking for Albarque sends", () => {
  render(<SentMessageDetail message={{ ...message, id: "draft-1", origin: undefined }} userId="user-1" />);
  expect(screen.getByText("Accepted by provider")).toBeInTheDocument();
  expect(conversation).toHaveBeenCalled();
});
