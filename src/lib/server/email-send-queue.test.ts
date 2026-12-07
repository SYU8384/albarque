import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), send: vi.fn(), writes: [] as Array<{ state?: string }>, draftState: "sending" }));
vi.mock("./email-drafts", () => ({ sendEmailDraft: mocks.send }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: mocks.rpc, from: (table: string) => {
  const query = { select: () => query, eq: () => query, in: () => query, update: (value: { state?: string }) => { mocks.writes.push(value); return query; }, maybeSingle: async () => ({ data: table === "email_drafts" ? { state: mocks.draftState } : row, error: null }), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve) };
  return query;
} }) }));
import { enqueueEmailSend, cancelQueuedEmailSend, getQueuedEmailSend, processQueuedEmailSend } from "./email-send-queue";
const id = "10000000-0000-4000-8000-000000000001";
const row = { id, user_id: "owner", draft_id: id, expected_updated_at: "2026-11-01T00:00:00Z", send_at: "2026-11-01T00:00:10Z", undo_until: "2026-11-01T00:00:10Z", state: "claimed", after_send: "waiting", completed_at: null };
beforeEach(() => { vi.clearAllMocks(); mocks.writes = []; mocks.draftState = "sending"; vi.stubEnv("ALBARQUE_SAFE_SEND_ENABLED", "true"); mocks.rpc.mockResolvedValue({ data: [row], error: null }); mocks.send.mockResolvedValue({ sentAt: "2026-11-01T00:00:12Z" }); });
afterEach(() => vi.unstubAllEnvs());
it("requires the rollout flag and does not silently send unsupported schedules immediately", async () => {
  vi.stubEnv("ALBARQUE_SAFE_SEND_ENABLED", "false");
  await expect(enqueueEmailSend("owner", id, { scheduledAt: "2026-11-02" })).rejects.toThrow("not available");
  expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
});
it("derives cancellation ownership from the authenticated user", async () => {
  await cancelQueuedEmailSend("owner", id);
  expect(mocks.rpc).toHaveBeenCalledWith("om_cancel_email_send", { p_user_id: "owner", p_id: id });
});
it("does not call the sender when an early, cancelled, or duplicate claim returns no row", async () => {
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  await processQueuedEmailSend(id);
  expect(mocks.send).not.toHaveBeenCalled();
});
it("uses the reviewed version and only records completion after the existing sender succeeds", async () => {
  await processQueuedEmailSend(id);
  expect(mocks.send).toHaveBeenCalledWith("owner", id, { afterSend: "waiting", expectedUpdatedAt: row.expected_updated_at });
  expect(mocks.writes[0].state).toBe("completed");
});
it.each(["bounced", "complained"])("records provider acceptance consistently after a %s", async draftState => {
  mocks.draftState = draftState;
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  await expect(getQueuedEmailSend("owner", id)).resolves.toMatchObject({ state: "completed" });
  await processQueuedEmailSend(id);
  expect(mocks.writes.map(write => write.state)).toEqual(["completed", "completed"]);
});

it("keeps an active draft claimed until the worker can establish failure", async () => {
  mocks.draftState = "draft";
  mocks.send.mockRejectedValue(new Error("Send failed before acceptance"));
  await expect(getQueuedEmailSend("owner", id)).resolves.toMatchObject({ state: "claimed" });
  expect(mocks.writes).toEqual([]);
  await processQueuedEmailSend(id);
  expect(mocks.writes[0].state).toBe("failed");
});

it("retains an ambiguous provider outcome and never retries it automatically", async () => {
  mocks.send.mockRejectedValue(new Error("Connection lost"));
  await processQueuedEmailSend(id);
  expect(mocks.writes[0].state).toBe("unknown");
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  await processQueuedEmailSend(id);
  expect(mocks.send).toHaveBeenCalledOnce();
});

it("queues an explicit future instant without sending immediately",async()=>{
 const scheduledAt=new Date(Date.now()+86400000).toISOString();
 await enqueueEmailSend("owner",id,{scheduledAt,expectedUpdatedAt:row.expected_updated_at});
 expect(mocks.rpc).toHaveBeenCalledWith("om_enqueue_email_send",expect.objectContaining({p_user_id:"owner",p_send_at:scheduledAt,p_expected:row.expected_updated_at}));expect(mocks.send).not.toHaveBeenCalled();
});
it.each(["", "tomorrow", "2020-01-01T00:00:00Z", "2099-01-01T00:00:00Z", "2026-11-12T12:00:00"])("rejects invalid or ambiguous scheduled send time %s",async scheduledAt=>{
 await expect(enqueueEmailSend("owner",id,{scheduledAt})).rejects.toThrow("future send time");expect(mocks.rpc).not.toHaveBeenCalled();
});
