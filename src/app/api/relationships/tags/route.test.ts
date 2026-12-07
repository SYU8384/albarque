import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: unknown, options?: { fallback?: (error: unknown) => Response }) => async (request: NextRequest) => {
    try { return await (handler as (user: { id: string }, request: NextRequest) => unknown)({ id: "owner" }, request); }
    catch (error) { if (options?.fallback) return options.fallback(error); throw error; }
  },
}));
vi.mock("@/lib/server/relationship-tags", () => ({ listRelationshipTags: mocks.list, createRelationshipTag: mocks.create }));
import { GET, POST } from "./route";

describe("relationship tag catalog API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads only the authenticated owner's tag projection", async () => {
    mocks.list.mockResolvedValue({ tags: [], suggestions: [] });
    const response = await GET(new NextRequest("https://app.example/api/relationships/tags"));
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith("owner");
  });

  it("creates or reuses a normalized tag for the selected person", async () => {
    mocks.create.mockResolvedValue({ id: "tag", label: "Professor" });
    const response = await POST(new NextRequest("https://app.example/api/relationships/tags", { method: "POST", body: JSON.stringify({ label: " Professor ", contactId: "person" }) }));
    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith("owner", " Professor ", "person");
  });

  it("rejects an invalid person without calling the store", async () => {
    const response = await POST(new NextRequest("https://app.example/api/relationships/tags", { method: "POST", body: JSON.stringify({ label: "Professor", contactId: 42 }) }));
    expect(response.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
