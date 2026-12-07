import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), mode: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: unknown, options?: { fallback?: (error: unknown) => Response }) => async (request: NextRequest, context: unknown) => {
    try { return await (handler as (user: { id: string }, request: NextRequest, context: unknown) => unknown)({ id: "owner" }, request, context); }
    catch (error) { return options?.fallback ? options.fallback(error) : Response.json({ error: String(error) }, { status: 500 }); }
  },
}));
vi.mock("@/lib/server/relationship-avatars", () => ({ readRelationshipAvatar: mocks.read, saveManualRelationshipAvatar: mocks.save, setRelationshipAvatarMode: mocks.mode }));
import { GET, POST } from "./route";

const context = { params: Promise.resolve({ id: "person" }) };

describe("relationship avatar route", () => {
  beforeEach(() => vi.clearAllMocks());

  it("serves only the authenticated owner's cached image", async () => {
    mocks.read.mockResolvedValue({ bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), contentType: "image/png" });
    const response = await GET(new NextRequest("https://app.example/api/relationships/person/avatar"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(mocks.read).toHaveBeenCalledWith("owner", "person");
  });

  it("uses initials or automatic mode without accepting arbitrary modes", async () => {
    mocks.mode.mockResolvedValue(false);
    const automatic = await POST(new NextRequest("https://app.example/api/relationships/person/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "automatic" }) }), context);
    expect(await automatic.json()).toEqual({ saved: true, available: false });
    const invalid = await POST(new NextRequest("https://app.example/api/relationships/person/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remote-url" }) }), context);
    expect(invalid.status).toBe(400);
    expect(mocks.mode).toHaveBeenCalledTimes(1);
  });

  it("uploads a manual image through the owner-scoped store", async () => {
    const response = await POST(new Request("https://app.example/api/relationships/person/avatar", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff]) }) as NextRequest, context);
    const payload = await response.json() as { error?: string };
    expect(response.status, payload.error).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("owner", "person", Buffer.from([0xff, 0xd8, 0xff]));
  });
});
