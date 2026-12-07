import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { dispatchEmailSendSettled } from "@/lib/email-send-events";
import { UpdatesContextActions } from "./UpdatesContextActions";

const at = new Date(Date.now() + 10_000).toISOString();
const send = { id: "s1", draftId: "d1", subject: "Re: Budget", sendAt: at, undoUntil: at, state: "pending" as const, completedAt: null };
const draft = { id: "d1", messageId: "m1", suggestedReply: "Thanks, confirmed.", updatedAt: "2026-12-05T00:00:00Z", state: "draft" };
const replyAction = { id: "reply", kind: "reply", title: "", state: "draft", draftId: "d1" };
const ok = <T,>(value: T) => ({ ok: true as const, value });

const transport = vi.hoisted(() => ({
  updateActions: { state: vi.fn(), prepare: vi.fn(), confirm: vi.fn() },
  mailDrafts: { patchEmailDraft: vi.fn(), sendEmailDraft: vi.fn(), deleteEmailDraft: vi.fn() },
  workspaceOps: { workspace: { get: vi.fn() } },
}));
vi.mock("@/lib/product-transport/context", () => ({ useProductTransport: () => transport }));
vi.mock("next-intl", () => ({ useLocale: () => "en", useTranslations: () => (key: string) => key }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ workspace: {}, updateWorkspaceState: vi.fn() }) }));
vi.mock("./DraftProgress", () => ({ useDraftProgress: () => ({ jobs: [], makeDraft: vi.fn() }) }));
vi.mock("./EmailSourcePreviewSheet", () => ({ EmailSourcePreviewSheet: () => null }));
vi.mock("@/components/manager-desk/email-draft-card", () => ({
  EmailDraftCard: ({ onSend }: { onSend: () => Promise<unknown> }) => <button type="button" onClick={() => void onSend()}>Send draft</button>,
}));

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  transport.updateActions.state.mockResolvedValue(ok({ status: "succeeded", actions: [replyAction] }));
  transport.updateActions.prepare.mockResolvedValue(ok({ action: replyAction, draft }));
  transport.mailDrafts.patchEmailDraft.mockResolvedValue(undefined);
  transport.mailDrafts.sendEmailDraft.mockResolvedValue({ queuedSend: send });
  transport.workspaceOps.workspace.get.mockResolvedValue({ workspace: undefined });
});

it("closes the reply once queued, shows Sending… on the action, and restores it after Undo", async () => {
  render(<UpdatesContextActions eventId="event-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "viewDraft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Send draft" }));

  await waitFor(() => expect(screen.queryByRole("button", { name: "Send draft" })).not.toBeInTheDocument());
  expect(transport.mailDrafts.sendEmailDraft).toHaveBeenCalledWith("d1", undefined, { expectedUpdatedAt: draft.updatedAt }, { resolveWhenQueued: true });
  expect(screen.getByRole("button", { name: "cardSending" })).toBeDisabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  const refreshes = transport.updateActions.state.mock.calls.length;
  act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...send, state: "cancelled" } }));
  await waitFor(() => expect(screen.getByRole("button", { name: "viewDraft" })).toBeEnabled());
  await waitFor(() => expect(transport.updateActions.state.mock.calls.length).toBeGreaterThan(refreshes));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("keeps the action until the refreshed state reports the reply as sent", async () => {
  render(<UpdatesContextActions eventId="event-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "viewDraft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Send draft" }));
  await screen.findByRole("button", { name: "cardSending" });

  transport.updateActions.state.mockResolvedValue(ok({ status: "succeeded", actions: [{ ...replyAction, state: "saved" }] }));
  act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...send, state: "completed" } }));
  expect(await screen.findByRole("button", { name: "viewReply" })).toBeEnabled();
});
