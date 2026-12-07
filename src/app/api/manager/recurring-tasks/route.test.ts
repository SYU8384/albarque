// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), rpc: vi.fn(), capabilities: vi.fn(),
}));

vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: (user: { id: string }, request: NextRequest) => Promise<Response>) =>
    (request: NextRequest) => handler({ id: "verified-owner" }, request),
}));
vi.mock("@/lib/server/recurring-tasks", async original => ({
  ...await original<typeof import("@/lib/server/recurring-tasks")>(),
  listRecurringTasks: mocks.list,
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/server/ai-capabilities", () => ({ getAiCapabilities: mocks.capabilities }));

import { GET, POST } from "./route";

const url = "http://app.test/api/manager/recurring-tasks";
const definition = { title: "Grants", query: "public research grants", timeZone: "Asia/Tokyo", localTime: "09:00", weekdays: [1, 2] };
const start = () => new NextRequest(url, {
  method: "POST",
  body: JSON.stringify({ action: "create", userId: "different-account", ...definition }),
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("lists a new workspace without creating or queuing a task", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", undefined);
  mocks.list.mockResolvedValue([]);
  const result = await GET(new NextRequest(url));
  expect(await result.json()).toEqual({ enabled: true, tasks: [] });
  expect(mocks.list).toHaveBeenCalledExactlyOnceWith("verified-owner");
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("starts a saved task for the authenticated owner only after an explicit create request", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", undefined);
  mocks.capabilities.mockResolvedValue({ available: true });
  mocks.rpc.mockResolvedValue({ data: "ok" });
  mocks.list.mockResolvedValue([{ title: definition.title, requested_at: "2026-11-30T12:00:00Z" }]);
  const result = await POST(start());
  expect(result.status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("om_manage_recurring_task", {
    p_user: "verified-owner", p_action: "create", p_id: null, p_revision: null, p_definition: definition,
  });
});

it("honors the deployment off switch on both reads and writes", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", "false");
  expect(await (await GET(new NextRequest(url))).json()).toEqual({ enabled: false, tasks: [] });
  expect((await POST(start())).status).toBe(404);
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.capabilities).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("keeps the AI access requirement before a task can start", async () => {
  vi.stubEnv("ALBARQUE_RECURRING_TASKS", undefined);
  mocks.capabilities.mockResolvedValue({ available: false });
  expect((await POST(start())).status).toBe(403);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
