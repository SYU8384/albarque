// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { POST as resolve } from "./route";
import { POST as draft } from "./draft/route";

const mock = vi.hoisted(() => ({ resolve: vi.fn(), prepare: vi.fn(), enabled: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (fn: (owner: { id: string }, req: NextRequest) => Promise<Response>) =>
    (req: NextRequest) => fn({ id: "verified-owner" }, req),
}));
vi.mock("@/lib/server/recurring-run-conversation", async original => ({
  ...await original<typeof import("@/lib/server/recurring-run-conversation")>(), resolveRunConversation: mock.resolve,
}));
vi.mock("@/lib/server/recurring-run-reply", () => ({ prepareRunReply: mock.prepare }));
vi.mock("@/lib/server/recurring-tasks", () => ({ recurringTasksEnabled: mock.enabled }));

const request = (body: unknown) => new NextRequest("http://app.test/api/manager/recurring-tasks/conversation", { method: "POST", body: JSON.stringify(body) });
const target = { taskId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", runId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
beforeEach(() => { vi.resetAllMocks(); mock.enabled.mockReturnValue(true); });
it("uses the verified owner and preserves read-only loading", async () => {
  mock.resolve.mockResolvedValue({ messages: [] });
  const response = await resolve(request({ ...target, userId: "other", create: false, locale: "ja" }));
  expect(response.status).toBe(200);
  expect(mock.resolve).toHaveBeenCalledWith("verified-owner", target, "ja", false);
});
it("generates a draft from a server-owned finding and ignores client-provided recipients and body", async () => {
  mock.prepare.mockResolvedValue({ drafts: [{ id: "draft" }] });
  const response = await draft(request({ ...target, matchUrl: "https://example.test", userId: "other", to: "attacker", body: "junk", locale: "ja" }));
  expect(await response.json()).toEqual({ draft: { id: "draft" } });
  expect(mock.prepare).toHaveBeenCalledWith({ userId: "verified-owner", target, locale: "ja", matchUrl: "https://example.test",
    instruction: "Prepare a draft for the selected finding.", signal: expect.anything(), turnKey: "source-button" });
});
it("maps missing and malformed targets and honors the deployment switch", async () => {
  expect((await resolve(request(null))).status).toBe(400);
  expect((await draft(request({ ...target, matchUrl: [] }))).status).toBe(400);
  mock.resolve.mockRejectedValue(new Error("RUN_MISSING"));
  expect((await resolve(request(target))).status).toBe(404);
  mock.enabled.mockReturnValue(false);
  expect((await draft(request(target))).status).toBe(404);
  expect((await resolve(request(target))).status).toBe(404);
  expect(mock.prepare).not.toHaveBeenCalled();
});
