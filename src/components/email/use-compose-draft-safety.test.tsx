import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useComposeDraftSafety, type ComposeSnapshot } from "./use-compose-draft-safety";
const api = vi.hoisted(() => ({ save: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api/email-drafts", () => ({ upsertComposeDraft: api.save, getStandaloneDraft: api.get }));
const snapshot: ComposeSnapshot = { accountId: "account", toEmails: ["fixture@example.com"], ccEmails: [], bccEmails: [], subject: "Subject", body: "First text", composeSignature: { closingPhrase: "Best,", signatureName: "Fixture" } };
const row = (body = snapshot.body, version = "v1") => ({ id: "10000000-0000-4000-8000-000000000001", updatedAt: version, state: "draft", accountId: "account", toEmail: "fixture@example.com", toEmails: snapshot.toEmails, ccEmails: [], bccEmails: [], subject: snapshot.subject, suggestedReply: body, composeSignature: snapshot.composeSignature, attachments: [] });
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); sessionStorage.clear(); api.get.mockResolvedValue(null); api.save.mockResolvedValue({ draft: row() }); });
afterEach(() => vi.useRealTimers());
it("serializes an in-flight create and newer edits with the acknowledged server version", async () => {
  let finish!: (value: unknown) => void;
  api.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({ draft: row("Latest text", "v2") });
  const onSaved = vi.fn();
  const view = renderHook(({ value }) => useComposeDraftSafety({ ownerId: "owner", snapshot: value, active: true, canSave: true, onSaved }), { initialProps: { value: snapshot } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.save).toHaveBeenCalledOnce();
  expect(api.save.mock.calls[0][1]).toMatchObject({ expectedOwnerId: "owner", clientDraftId: expect.any(String), body: "First text" });
  view.rerender({ value: { ...snapshot, body: "Latest text" } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.save).toHaveBeenCalledOnce();
  await act(async () => { finish({ draft: row() }); });
  expect(api.save).toHaveBeenLastCalledWith(row().id, expect.objectContaining({ expectedUpdatedAt: "v1", body: "Latest text" }));
  expect(view.result.current.state).toBe("saved");
});
it("retains text on failure and recovers an exact successful write whose response was lost", async () => {
  api.save.mockRejectedValue(new Error("Offline"));
  const onSaved = vi.fn();
  const view = renderHook(() => useComposeDraftSafety({ ownerId: "owner", snapshot, active: true, canSave: true, onSaved }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(view.result.current.state).toBe("error");
  expect(JSON.parse(sessionStorage.getItem("om-mail-compose:owner:active")!).snapshot.body).toBe("First text");
  const id = api.save.mock.calls[0][1].clientDraftId;
  api.get.mockResolvedValue({ ...row(), id });
  await act(async () => { await view.result.current.saveNow(); });
  expect(api.save.mock.calls[1][1].clientDraftId).toBe(id);
  expect(view.result.current.state).toBe("saved");
});
it("restores local text offline but requires a version-checked server save before sending", async () => {
  sessionStorage.setItem("om-mail-compose:owner:active", JSON.stringify({ ownerId: "owner", clientId: row().id, draftId: row().id, version: "v1", snapshot }));
  api.get.mockRejectedValue(new Error("Offline"));
  api.save.mockRejectedValue(new Error("Offline"));
  const view = renderHook(() => useComposeDraftSafety({ ownerId: "owner", snapshot: { ...snapshot, body: "" }, active: true, canSave: true, onSaved: vi.fn() }));
  let restored: ComposeSnapshot | null = null;
  await act(async () => { restored = await view.result.current.restore(); });
  expect(restored).toEqual(snapshot);
  await act(async () => { await view.result.current.saveNow(); });
  expect(api.save).toHaveBeenCalledWith(row().id, expect.objectContaining({ expectedOwnerId: "owner", expectedUpdatedAt: "v1" }));
  expect(view.result.current.state).toBe("error");
});
it("does not resurrect a sent draft from a stale browser copy", async () => {
  sessionStorage.setItem("om-mail-compose:owner:active", JSON.stringify({ ownerId: "owner", clientId: row().id, draftId: row().id, version: "v1", snapshot }));
  api.get.mockResolvedValue({ ...row(), state: "sent" });
  const view = renderHook(() => useComposeDraftSafety({ ownerId: "owner", snapshot, active: true, canSave: true, onSaved: vi.fn() }));
  await act(async () => { await expect(view.result.current.restore()).rejects.toThrow("no longer editable"); });
  expect(api.save).not.toHaveBeenCalled();
});

it("retains an alias in saves and refuses recovery confirmation from another sender", async () => {
 const aliasSnapshot = { ...snapshot, fromEmail: "alias@example.org" };
 api.save.mockRejectedValue(new Error("Response lost")); api.get.mockResolvedValue({ ...row(), senderEmail: "owner@gmail.com" });
 const view = renderHook(() => useComposeDraftSafety({ ownerId: "owner", snapshot: aliasSnapshot, active: true, canSave: true, onSaved: vi.fn() }));
 await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
 expect(api.save.mock.calls[0][1]).toMatchObject({ fromEmail: "alias@example.org" });
 expect(view.result.current.state).toBe("error");
 expect(JSON.parse(sessionStorage.getItem("om-mail-compose:owner:active")!).snapshot.fromEmail).toBe("alias@example.org");
 api.get.mockResolvedValue({ ...row(), senderEmail: "alias@example.org" });
 await act(async () => { await view.result.current.saveNow(); });
 expect(view.result.current.state).toBe("saved");
});
