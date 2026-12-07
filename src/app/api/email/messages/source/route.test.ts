import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ find: vi.fn(), authenticated: true, db: { source: true } }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authenticated) throw new Error("Authentication required.");
    return { id: "owner" };
  },
  authApiErrorResponse: (error: Error) => error.message === "Authentication required." ? { status: 401, body: { error: error.message } } : undefined,
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => mocks.db }));
vi.mock("@/lib/server/email-delivery-identity", () => ({ findEmailDeliverySource: mocks.find }));
import { GET } from "./route";
const key = "b".repeat(64);
function request(params: Record<string, string>) {
  return new NextRequest("https://app.test/api/email/messages/source?" + new URLSearchParams(params));
}
beforeEach(() => { mocks.find.mockReset(); mocks.authenticated = true; });
describe("archived email source route", () => {
  it("uses the authenticated owner and returns only the matching source ID", async () => {
    mocks.find.mockResolvedValue("original");
    const result = await GET(request({ key, subject: "Original subject" }));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ messageId: "original" });
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.find).toHaveBeenCalledWith("owner", key, "Original subject", mocks.db);
  });
  it("requires sign-in", async () => {
    mocks.authenticated = false;
    expect((await GET(request({ key, subject: "Original subject" }))).status).toBe(401);
    expect(mocks.find).not.toHaveBeenCalled();
  });
  const invalidReferences: Record<string, string>[] = [{ key: "invalid", subject: "Subject" }, { key }, { key, subject: "x".repeat(2001) }];
  it.each(invalidReferences)("rejects invalid references %o", async params => {
    expect((await GET(request(params))).status).toBe(400);
    expect(mocks.find).not.toHaveBeenCalled();
  });
  it("returns a missing-source result without substituting another message", async () => {
    mocks.find.mockResolvedValue(undefined);
    expect((await GET(request({ key, subject: "Original subject" }))).status).toBe(404);
  });
});
