import { beforeEach, describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), interpret: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: (error: Error) => error.message === "unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : undefined }));
vi.mock("@/lib/server/briefing-selection", async importOriginal => ({ ...await importOriginal<object>(), interpretBriefingForUser: mocks.interpret }));
import { POST } from "./route";
const request = (body: unknown) => new NextRequest("https://example.com/api/manager/routines/interpret", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({ id: "owner" }); });
describe("routine interpretation endpoint", () => {
  it("requires authentication before resolving categories", async () => {
    mocks.auth.mockRejectedValueOnce(new Error("unauthorized"));
    expect((await POST(request({ description: "Hollin" }))).status).toBe(401);
    expect(mocks.interpret).not.toHaveBeenCalled();
  });
  it("returns Gone without running briefing interpretation", async () => {
    expect((await POST(request({ description: "Unknown category", userId: "someone" }))).status).toBe(410);
    expect(mocks.interpret).not.toHaveBeenCalled();
  });
  it("retires interpretation regardless of the request body", async () => {
    expect((await POST(request({ description: 7 }))).status).toBe(410);
  });
});
