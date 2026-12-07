import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEmailWorkflow } from "./use-email-workflow";
import type { WorkspaceCore } from "./use-workspace-core";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { PendingEmailDraft, Workspace } from "@/lib/types";
import { EMAIL_SEND_QUEUED_EVENT, EMAIL_SEND_SETTLED_EVENT } from "@/lib/email-send-events";

const notifications = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/components/primitives/Toast", () => ({ useOptionalToast: () => notifications }));
// Connector settings are outside this test; apply only the reloaded drafts and messages.
vi.mock("./shared", async importOriginal => ({
  ...await importOriginal<typeof import("./shared")>(),
  workspaceWithEmailState: (workspace: Workspace, _settings: unknown, drafts: PendingEmailDraft[], messages = workspace.emailMessages) => ({ ...workspace, emailDrafts: drafts, emailMessages: messages }),
}));

const draft: PendingEmailDraft = { id: "draft", provider: "gmail", fromEmail: "sender@example.com", toEmail: "sender@example.com", subject: "Reply", summary: "Reply", suggestedReply: "Thanks", actionItems: [], state: "draft", attachments: [], receivedAt: "received", updatedAt: "reviewed" };
const recipients = { toEmails: ["sender@example.com"], ccEmails: [], bccEmails: [], replyMode: "sender_only" as const, expectedUpdatedAt: "reviewed", suggestedReply: "Thanks" };
const at = "2026-12-05T10:00:10.000Z";
const queuedSend = { id: "send-1", draftId: "draft", subject: "Reply", sendAt: at, undoUntil: at, state: "pending", completedAt: null };

afterEach(() => { vi.unstubAllGlobals(); notifications.toast.mockClear(); });

function workflow(sendResponse: unknown) {
  let workspace: Workspace = { ...initialWorkspace, emailDrafts: [draft], emailMessages: [] };
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/send")) return Response.json(sendResponse);
    if (url === "/api/email/drafts/draft") return Response.json({ draft: { ...draft, updatedAt: "saved" } });
    if (url.startsWith("/api/email/drafts")) return Response.json({ drafts: [draft] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  const core = { get loadedWorkspace() { return workspace; }, get workspace() { return workspace; }, hydrationRevision: 0, hydrated: { current: false }, updateWorkspaceState: (updater: (current: Workspace) => Workspace) => { workspace = updater(workspace); } } as unknown as WorkspaceCore;
  const hook = renderHook(() => useEmailWorkflow(core, "owner"));
  return { ...hook, fetchMock, workspace: () => workspace };
}
const settle = (state: string) => act(async () => {
  window.dispatchEvent(new CustomEvent(EMAIL_SEND_SETTLED_EVENT, { detail: { ownerId: "owner", send: { ...queuedSend, state } } }));
  await Promise.resolve();
});
const urls = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([url]) => String(url));

describe("reply send with delayed sending", () => {
  it("resolves once queued, without polling the queue or announcing a sent email", async () => {
    const queued = vi.fn();
    window.addEventListener(EMAIL_SEND_QUEUED_EVENT, queued);
    const { result, fetchMock, workspace } = workflow({ queuedSend, ownerId: "owner" });
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(true); });
    window.removeEventListener(EMAIL_SEND_QUEUED_EVENT, queued);
    expect(queued).toHaveBeenCalledOnce();
    expect(urls(fetchMock).some(url => url.includes("/send-queue/"))).toBe(false);
    expect(notifications.toast).not.toHaveBeenCalledWith(expect.objectContaining({ body: "Email sent." }));
    expect(notifications.toast).not.toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
    expect(workspace().emailDrafts).toEqual([]);
  });

  it("reloads the saved draft after Undo, without an error", async () => {
    const { result, fetchMock, workspace } = workflow({ queuedSend, ownerId: "owner" });
    await act(async () => { await result.current.sendPendingEmailDraft("draft", recipients); });
    fetchMock.mockClear();
    await settle("cancelled");
    await vi.waitFor(() => expect(urls(fetchMock)).toContain("/api/email/drafts"));
    await vi.waitFor(() => expect(workspace().emailDrafts.map(item => item.id)).toEqual(["draft"]));
    expect(notifications.toast).not.toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
  });

  it("does not reload when the queued send completes", async () => {
    const { result, fetchMock } = workflow({ queuedSend, ownerId: "owner" });
    await act(async () => { await result.current.sendPendingEmailDraft("draft", recipients); });
    fetchMock.mockClear();
    await settle("completed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the immediate sent receipt when delayed sending is off", async () => {
    const { result, workspace } = workflow({ ok: true, sentAt: "2026-12-05T10:00:00.000Z" });
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(true); });
    expect(notifications.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "success", body: "Email sent." }));
    expect(workspace().emailDrafts).toEqual([]);
  });
});
