// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), route: vi.fn(), call: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: m.auth, authApiErrorResponse: (error: Error) => error.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null,
}));
vi.mock("@/lib/server/ai-capabilities", () => ({ requireAiAccess: m.access, AiAccessError: class extends Error {} }));
vi.mock("@/lib/server/llm-routing", () => ({ runWithLlmRouting: m.route }));
vi.mock("@/lib/server/direct-provider", () => ({ callDirectModel: m.call, resolveDirectConnection: m.resolve }));
import { POST } from "./route";

const request = (body: object) => new Request("https://app.test/api/notes/assist", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockResolvedValue({ id: "owner" });
  m.access.mockResolvedValue({});
  m.resolve.mockResolvedValue({ baseUrl: "https://configured.invalid" });
  m.call.mockResolvedValue({ text: "Revised text", usage: { prompt_tokens: 20, completion_tokens: 4 } });
  m.route.mockImplementation(async ({ invoke }) => invoke({
    connection: { runtime_ref: "configured", applied_version: 12 }, model: { model_key: "selected-model" },
  }));
});

it("uses the authenticated owner's configured chat connection without tools", async () => {
  const result = await POST(request({ action: "refine", text: "Draft text", instructions: "", userId: "other", model: "foreign" }));
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual({ suggestion: "Revised text" });
  expect(m.access).toHaveBeenCalledWith("owner");
  expect(m.route).toHaveBeenCalledWith(expect.objectContaining({ workflow: "chat", userId: "owner" }));
  expect(m.resolve).toHaveBeenCalledWith("configured", 12, "selected-model");
  expect(m.call).toHaveBeenCalledWith(expect.objectContaining({ model: "selected-model", capacityOwner: "owner" }));
  expect(m.call.mock.calls[0][0].tools).toBeUndefined();
});

it("rejects unauthenticated and oversized requests before routing", async () => {
  m.auth.mockRejectedValueOnce(new Error("Unauthorized"));
  expect((await POST(request({}))).status).toBe(401);
  expect((await POST(request({ action: "refine", text: "x".repeat(24_001), instructions: "" }))).status).toBe(400);
  expect(m.route).not.toHaveBeenCalled();
});
