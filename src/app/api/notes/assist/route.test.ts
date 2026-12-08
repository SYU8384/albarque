// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: m.auth, authApiErrorResponse: (error: Error) => error.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null,
}));
vi.mock("@/lib/server/ai-capabilities", () => ({ requireAiAccess: m.access, AiAccessError: class extends Error {} }));
vi.mock("@/lib/server/model-call", async original => ({ ...await original<object>(), callModel: (await import("@/lib/server/model-call/testing")).modelCalls.callModel }));
import { modelCalls } from "@/lib/server/model-call/testing";
import { POST } from "./route";

const request = (body: object) => new Request("https://app.test/api/notes/assist", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockResolvedValue({ id: "owner" });
  m.access.mockResolvedValue({});
  modelCalls.reset().always({ text: "Revised text" });
});

it("uses the authenticated owner's configured chat connection without tools", async () => {
  const result = await POST(request({ action: "refine", text: "Draft text", instructions: "", userId: "other", model: "foreign" }));
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual({ suggestion: "Revised text" });
  expect(m.access).toHaveBeenCalledWith("owner", undefined, "chat");
  expect(modelCalls.requests).toHaveLength(1);
  expect(modelCalls.requests[0]).toMatchObject({ workflow: "chat", userId: "owner", priority: "foreground" });
  expect(modelCalls.turns[0].tools).toBeUndefined();
  // Free text: a Markdown revision is not asked to be a JSON object.
  expect(modelCalls.turns[0].output).toBe("text");
});

it("rejects unauthenticated and oversized requests before routing", async () => {
  m.auth.mockRejectedValueOnce(new Error("Unauthorized"));
  expect((await POST(request({}))).status).toBe(401);
  expect((await POST(request({ action: "refine", text: "x".repeat(24_001), instructions: "" }))).status).toBe(400);
  expect(modelCalls.requests).toHaveLength(0);
});
