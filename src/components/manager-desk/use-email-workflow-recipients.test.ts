import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEmailWorkflow } from "./use-email-workflow";
import type { WorkspaceCore } from "./use-workspace-core";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { PendingEmailDraft, Workspace } from "@/lib/types";

const notifications = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/components/primitives/Toast", () => ({ useOptionalToast: () => notifications }));

const draft: PendingEmailDraft = { id: "draft", provider: "gmail", fromEmail: "sender@example.com", toEmail: "sender@example.com", subject: "Reply", summary: "Reply", suggestedReply: "Thanks", actionItems: [], state: "draft", attachments: [], receivedAt: "received", updatedAt: "reviewed" };
const recipients = { toEmails: ["one@example.com", "two@example.com"], ccEmails: ["cc@example.com"], bccEmails: ["bcc@example.com"], replyMode: "custom" as const, expectedUpdatedAt: "reviewed", suggestedReply: "Edited body" };
afterEach(() => { vi.unstubAllGlobals(); notifications.toast.mockClear(); });
function workflow() {
  let workspace: Workspace = { ...initialWorkspace, emailDrafts: [draft], emailMessages: [] };
  const core = { loadedWorkspace: workspace, workspace, hydrationRevision: 0, hydrated: { current: false }, updateWorkspaceState: (updater: (current: Workspace) => Workspace) => { workspace = updater(workspace); } } as unknown as WorkspaceCore;
  return renderHook(() => useEmailWorkflow(core, "owner"));
}
describe("recipient save-before-send", () => {
  it("sends only after saving all reviewed fields and uses the returned version", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ draft: { ...draft, ...recipients, updatedAt: "saved" } }), { status: 200 })).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock); const { result } = workflow();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(true); });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject(recipients);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/email/drafts/draft/send");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ expectedUpdatedAt: "saved" });
  });
  it("reads persisted delivery after a lost response and only sends once", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/send")) throw new Error("Response lost");
      if (url.endsWith("/snapshot")) {
        return Response.json({ draft: { ...draft, state: "sent", ownerId: "owner" } });
      }
      return Response.json({ draft: { ...draft, updatedAt: "saved" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = workflow();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(true); });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/email/drafts/draft",
      "/api/email/drafts/draft/send",
      "/api/email/drafts/draft/snapshot",
    ]);
    expect(notifications.toast).toHaveBeenCalledWith(expect.objectContaining({ body: "Email sent." }));
  });

  it("only reads status on another click while delivery is uncertain", async () => {
    let snapshotCount = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/send")) throw new Error("Response lost");
      if (url.endsWith("/snapshot")) {
        snapshotCount++;
        return Response.json({ draft: { ...draft, state: snapshotCount === 1 ? "delivery_unknown" : "sent", ownerId: snapshotCount === 1 ? "owner" : "different-owner" } });
      }
      return Response.json({ draft: { ...draft, updatedAt: "saved" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = workflow();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(false); });
    fetchMock.mockClear();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(false); });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/email/drafts/draft/snapshot"]);
  });

  it.each([409, 500])("does not send after save failure %s", async status => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Could not save" }), { status }));
    vi.stubGlobal("fetch", fetchMock); const { result } = workflow();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(false); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not send when the saved version cannot be confirmed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock); const { result } = workflow();
    await act(async () => { expect(await result.current.sendPendingEmailDraft("draft", recipients)).toBe(false); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("transient email notifications", () => {
  it("notifies every repeated discard without leaving a persistent status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }))));
    const { result } = workflow();
    for (let index = 0; index < 2; index++) {
      await act(async () => { expect(await result.current.rejectPendingEmailDraft("draft")).toBe(true); });
    }
    expect(notifications.toast).toHaveBeenCalledTimes(2);
    expect(notifications.toast).toHaveBeenLastCalledWith({ tone: "success", body: "Draft discarded.", durationMs: 4000 });
    expect(result.current.emailStatus).toBe("");
  });
  it("reports saved drafts as temporary confirmations", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ draft: { ...draft, updatedAt: "saved" } }))));
    const { result } = workflow();
    await act(async () => { expect(await result.current.savePendingEmailDraft("draft", "Edited")).toBe(true); });
    expect(notifications.toast).toHaveBeenCalledWith({ tone: "success", body: "Draft saved.", durationMs: 4000 });
    expect(result.current.emailStatus).toBe("");
  });
  it("reports a failed discard for six seconds and preserves the draft", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Request failed." }), { status: 500 })));
    const { result } = workflow();
    await act(async () => { expect(await result.current.rejectPendingEmailDraft("draft")).toBe(false); });
    expect(notifications.toast).toHaveBeenCalledWith({ tone: "error", body: "Request failed.", durationMs: 6000 });
    expect(result.current.emailStatus).toBe("");
  });
});
