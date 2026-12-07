import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), unread: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/server/manager-updates", () => ({ getUpdatesState: mocks.get, getUpdatesUnread: mocks.unread, patchUpdates: mocks.patch }));
vi.mock("@/lib/server/route-envelope", () => ({ withRouteAuth: (handler: Function) => (request: unknown) => handler({ id: "authenticated-owner" }, request) }));
import { GET, PATCH } from "./route";
import { NextRequest } from "next/server";
beforeEach(() => { vi.clearAllMocks(); mocks.get.mockResolvedValue({ conversationId: "updates", paused: false }); mocks.patch.mockResolvedValue({ paused: true }); });
it("uses authenticated ownership and accepts browser timezone", async () => {
  const result = await GET(new NextRequest("https://example.test/api/manager/updates?timeZone=Asia%2FTokyo&locale=zh-CN"));
  expect(result.status).toBe(200);
  expect(mocks.get).toHaveBeenCalledWith("authenticated-owner", undefined, "Asia/Tokyo", "zh-CN");
});
it("uses only the authenticated owner's unread lookup for the sidebar", async () => {
  mocks.unread.mockResolvedValue({ unread: 3 });
  const result = await GET(new NextRequest("https://example.test/api/manager/updates?view=unread&userId=other&timeZone=Asia%2FTokyo&locale=zh-CN"));
  expect(await result.json()).toEqual({ unread: 3 });
  expect(mocks.unread).toHaveBeenCalledWith("authenticated-owner", undefined, "Asia/Tokyo", "zh-CN");
  expect(mocks.get).not.toHaveBeenCalled();
});
it("rejects invalid timezone", async () => {
  expect((await GET(new NextRequest("https://example.test/api/manager/updates?timeZone=Invalid"))).status).toBe(400);
  expect(mocks.get).not.toHaveBeenCalled();
});
it("does not trust client user id", async () => {
  const req = new NextRequest("https://example.test/api/manager/updates", { method: "PATCH", body: JSON.stringify({ action: "pause", userId: "another-owner" }) });
  expect((await PATCH(req)).status).toBe(200);
  expect(mocks.patch).toHaveBeenCalledWith("authenticated-owner", "pause", undefined, undefined);
});
it.each([{ action: "send" }, { action: "dismiss", eventId: "bad-id" }, { action: "read" }])("rejects malformed actions %j", async body => {
  expect((await PATCH(new NextRequest("https://example.test/api/manager/updates", { method: "PATCH", body: JSON.stringify(body) }))).status).toBe(400);
  expect(mocks.patch).not.toHaveBeenCalled();
});
