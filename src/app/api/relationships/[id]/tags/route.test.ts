import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: unknown, options?: { fallback?: (error: unknown) => Response }) => async (request: NextRequest, context: unknown) => {
    try { return await (handler as (user: { id: string }, request: NextRequest, context: unknown) => unknown)({ id: "owner" }, request, context); }
    catch (error) { if (options?.fallback) return options.fallback(error); throw error; }
  },
}));
vi.mock("@/lib/server/relationship-tags", () => ({ addRelationshipTagToContact: mocks.add, removeRelationshipTagFromContact: mocks.remove }));
import { DELETE, POST } from "./route";

const context = { params: Promise.resolve({ id: "person" }) };
const request = (method: string, tagId: unknown) => new NextRequest("https://app.example/api/relationships/person/tags", { method, body: JSON.stringify({ tagId }) });

describe("contact tag membership API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("adds and removes only the selected owner's membership", async () => {
    const added = await POST(request("POST", "tag"), context);
    const removed = await DELETE(request("DELETE", "tag"), context);
    expect(added.status).toBe(200);
    expect(removed.status).toBe(200);
    expect(mocks.add).toHaveBeenCalledWith("owner", "person", "tag");
    expect(mocks.remove).toHaveBeenCalledWith("owner", "person", "tag");
  });

  it("rejects missing tag IDs without writing", async () => {
    const response = await POST(request("POST", null), context);
    expect(response.status).toBe(400);
    expect(mocks.add).not.toHaveBeenCalled();
  });
});
