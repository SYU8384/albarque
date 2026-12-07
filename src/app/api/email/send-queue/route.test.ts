import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ authenticated: true, list: vi.fn(), get: vi.fn(), cancel: vi.fn(), process: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => { if (!mocks.authenticated) throw new Error("Authentication required."); return { id: "authenticated-owner" }; },
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.message === "Authentication required." ? { status: 401, body: { error: "Authentication required." } } : undefined,
}));
vi.mock("@/lib/server/email-send-queue", () => ({ listQueuedEmailSends: mocks.list, getQueuedEmailSend: mocks.get, cancelQueuedEmailSend: mocks.cancel, safeSendEnabled: () => true, processDueEmailSends: mocks.process }));
import { GET } from "./route";
import { DELETE } from "./[id]/route";
import { GET as cron } from "../../cron/email-send-queue/route";
beforeEach(() => { vi.clearAllMocks(); mocks.authenticated = true; mocks.list.mockResolvedValue([]); mocks.cancel.mockResolvedValue({ state: "cancelled" }); mocks.process.mockResolvedValue({ processed: 0 }); });
afterEach(() => vi.unstubAllEnvs());
it("rejects unauthenticated queue access", async () => {
  mocks.authenticated = false;
  const response = await GET(new NextRequest("https://app.test/api/email/send-queue"));
  expect(response.status).toBe(401); expect(mocks.list).not.toHaveBeenCalled();
});
it("scopes status and cancellation to the session owner, ignoring caller-supplied ownership", async () => {
  await GET(new NextRequest("https://app.test/api/email/send-queue?userId=someone-else"));
  expect(mocks.list).toHaveBeenCalledWith("authenticated-owner");
  await DELETE(new NextRequest("https://app.test/api/email/send-queue/intent", { method: "DELETE", body: JSON.stringify({ userId: "someone-else" }) }), { params: Promise.resolve({ id: "intent" }) });
  expect(mocks.cancel).toHaveBeenCalledWith("authenticated-owner", "intent");
});
it("requires the cron authorization before processing any queued sends", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("CRON_SECRET", "fixture-cron-secret");
  const denied = await cron(new NextRequest("https://app.test/api/cron/email-send-queue"));
  expect(denied.status).toBe(401); expect(mocks.process).not.toHaveBeenCalled();
  const allowed = await cron(new NextRequest("https://app.test/api/cron/email-send-queue", { headers: { authorization: "Bearer fixture-cron-secret" } }));
  expect(allowed.status).toBe(200); expect(mocks.process).toHaveBeenCalledOnce();
});
