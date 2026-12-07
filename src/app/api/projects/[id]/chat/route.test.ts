import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authenticated: true, submit: vi.fn(), get: vi.fn(), process: vi.fn(), after: vi.fn() }));
vi.mock("next/server", async actual => ({ ...await actual<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: async () => { if (!mocks.authenticated) throw new Error("auth"); return { id: "owner" }; }, authApiErrorResponse: (e: Error) => e.message === "auth" ? { status: 401, body: { error: "Sign in" } } : undefined }));
vi.mock("@/lib/server/project-chat", () => ({ submitProjectChat: mocks.submit, getProjectChat: mocks.get }));
vi.mock("@/lib/server/manager-chat-runs", () => ({ processManagerChatRun: mocks.process }));
import { GET, POST } from "./route";
const id = "10000000-0000-4000-8000-000000000001", context = { params: Promise.resolve({ id }) };
const input = () => ({ requestId: id, message: "An update", locale: "en", timeZone: "Asia/Tokyo" });
const request = (body: unknown) => new NextRequest(`http://localhost/api/projects/${id}/chat`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
beforeEach(() => { vi.clearAllMocks(); mocks.authenticated = true; mocks.submit.mockResolvedValue({ id: "run", status: "queued" }); mocks.get.mockResolvedValue({ messages: [] }); });
it("authenticates reads and submissions before reaching project data", async () => {
  mocks.authenticated = false; expect((await GET(new NextRequest("http://localhost"), context)).status).toBe(401); expect((await POST(request(input()), context)).status).toBe(401); expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.submit).not.toHaveBeenCalled();
});
it.each([{ message: "" }, { requestId: "bad" }, { locale: "unknown" }, { timeZone: "Not/AZone" }])("rejects invalid submissions: %j", async change => {
  expect((await POST(request({ ...input(), ...change }), context)).status).toBe(400); expect(mocks.submit).not.toHaveBeenCalled();
});
it("admits once and schedules independent processing after returning 202", async () => {
  const response = await POST(request(input()), context); expect(response.status).toBe(202);
  expect(mocks.submit).toHaveBeenCalledWith("owner", id, input()); expect(mocks.after).toHaveBeenCalledOnce(); expect(mocks.process).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0][0](); expect(mocks.process).toHaveBeenCalledWith("run");
});
it("does not restart completed duplicate submissions", async () => {
  mocks.submit.mockResolvedValue({ id: "run", status: "succeeded" }); expect((await POST(request(input()), context)).status).toBe(202); expect(mocks.after).not.toHaveBeenCalled();
});
it("maps overlapping admission to conflict without starting another worker", async () => {
  mocks.submit.mockRejectedValue(new Error("CHAT_ALREADY_ACTIVE")); expect((await POST(request(input()), context)).status).toBe(409); expect(mocks.after).not.toHaveBeenCalled();
});
