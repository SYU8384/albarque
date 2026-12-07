import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), capability: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.auth,
  authApiErrorResponse: () => undefined
}));
vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  getAiCapabilities: mocks.capability
}));
beforeEach(() => { mocks.auth.mockReset(); mocks.capability.mockReset(); });
it("returns only the authenticated account plan with private no-store headers", async () => {
  mocks.auth.mockResolvedValue({ id: "caller" });
  const plan = { tier: "pro", source: "grandfathered_alpha", status: "active", trialEndsAt: null };
  mocks.capability.mockResolvedValue({ plan, permitted: true, available: false, reason: "not_connected" });
  const { GET } = await import("./route");
  const result = await GET(new NextRequest("https://app.example/api/workspace/capabilities?userId=someone-else"));
  expect(mocks.capability).toHaveBeenCalledWith("caller");
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await result.json()).toMatchObject({ plan, ai: { permitted: true, available: false } });
});
it("answers for the workflow the page names, and ignores one that does not exist", async () => {
  mocks.auth.mockResolvedValue({ id: "caller" });
  mocks.capability.mockResolvedValue({ plan: { tier: "pro" }, permitted: true, available: true, reason: "ready" });
  const { GET } = await import("./route");
  await GET(new NextRequest("https://app.example/api/workspace/capabilities?workflow=chat"));
  expect(mocks.capability).toHaveBeenLastCalledWith("caller", undefined, "chat");
  await GET(new NextRequest("https://app.example/api/workspace/capabilities?workflow=nonsense"));
  expect(mocks.capability).toHaveBeenLastCalledWith("caller");
});
it("does not read any plan when authentication fails", async () => {
  mocks.auth.mockRejectedValue(new Error("Authentication required"));
  const { GET } = await import("./route");
  const result = await GET(new NextRequest("https://app.example/api/workspace/capabilities"));
  expect(result.ok).toBe(false);
  expect(mocks.capability).not.toHaveBeenCalled();
});