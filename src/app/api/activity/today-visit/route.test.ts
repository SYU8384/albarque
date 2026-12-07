import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ visit: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: (user: { id: string }, request: NextRequest) => Promise<Response>) =>
    (request: NextRequest) => handler({ id: "owner" }, request),
}));
vi.mock("@/lib/server/product-activity", () => ({ recordTodayVisit: mocks.visit }));
import { POST } from "./route";

const post = (body: unknown) => POST(new NextRequest("https://app.albarque.com/api/activity/today-visit", {
  method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" },
}));

describe("Today visit route", () => {
  beforeEach(() => mocks.visit.mockReset().mockResolvedValue(undefined));
  it("records the signed-in user's visit and whether mail rows showed", async () => {
    const response = await post({ mailRows: true, userId: "someone-else" });
    expect(response.status).toBe(200);
    expect(mocks.visit).toHaveBeenCalledWith("owner", true);
  });
  it.each([{}, { mailRows: "yes" }, "not json"])("rejects %j", async body => {
    expect((await post(body)).status).toBe(400);
    expect(mocks.visit).not.toHaveBeenCalled();
  });
});
