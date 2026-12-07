// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), read: vi.fn(), route: vi.fn(), resolve: vi.fn(), call: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: m.auth, authApiErrorResponse: (e: Error) => e.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null }));
vi.mock("@/lib/server/ai-capabilities", () => ({ requireAiAccess: m.access, AiAccessError: class extends Error {} }));
vi.mock("@/lib/server/today-context", () => ({ readTodayContext: m.read }));
vi.mock("@/lib/server/llm-routing", () => ({ runWithLlmRouting: m.route }));
vi.mock("@/lib/server/direct-provider", () => ({ resolveDirectConnection: m.resolve, callDirectModel: m.call }));
import { POST } from "./route";
const id = "10000000-0000-4000-8000-000000000001";
const input = { day: "2026-11-07", locale: "ja", timeZone: "Asia/Tokyo", sources: [{ key: "paper", kind: "project", id }] };
const request = (body: unknown) => new Request("https://app.test/api/today/focus", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => {
  vi.resetAllMocks(); m.auth.mockResolvedValue({ id: "owner" }); m.access.mockResolvedValue({});
  m.read.mockResolvedValue({ now: "2026-11-07T04:00:00Z", day: input.day, timeZone: input.timeZone, sources: [{ ...input.sources[0], title: "Current paper", evidence: { summary: "Ready for review" } }], schedule: [], incomplete: false });
  m.resolve.mockResolvedValue({ protocol: "openai-responses", baseUrl: "https://configured.invalid" });
  m.call.mockResolvedValue({ text: JSON.stringify({ work: [{ key: "s0", reason: "共同研究者が確認を待っています。" }], mail: [] }) });
  m.route.mockImplementation(async options => { const result = await options.invoke({ connection: { runtime_ref: "configured", applied_version: 7 }, model: { model_key: "selected" } }); if (!result.valid) throw new Error("LLM_BLOCKED: assessment_validation_failed"); return result; });
});
it("uses one configured-model call with canonical summaries and grounded references", async () => {
  const response = await POST(request({ ...input, userId: "foreign", bodyText: "FORGED" }));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(m.read).toHaveBeenCalledWith("owner", expect.objectContaining({ sources: input.sources }), "Asia/Tokyo");
  expect(m.resolve).toHaveBeenCalledWith("configured", 7, "selected");
  expect(m.route).toHaveBeenCalledWith(expect.objectContaining({ maxInferenceAttempts: 1, safeToRetry: false, userId: "owner", capacityWaitSignal: expect.any(AbortSignal) }));
  const call = m.call.mock.calls[0][0];
  expect(call.reasoningEffort).toBe("low"); expect(call.tools).toBeUndefined(); expect(JSON.stringify(call.messages)).not.toContain("FORGED");
  expect(call.messages[0].content).toContain("expired historical request");
  expect(call.messages[0].content).toContain("unresolved requests and decisions");
  expect(call.messages[0].content).toContain("at most five work items");
  expect(call.messages[1].content).toContain("2026-11-07");
});
it("rejects invalid or unauthenticated requests before model use", async () => {
  expect((await POST(request({ ...input, sources: [{ ...input.sources[0], id: "bad" }] }))).status).toBe(400);
  m.auth.mockRejectedValueOnce(new Error("Unauthorized")); expect((await POST(request(input))).status).toBe(401);
  expect(m.call).not.toHaveBeenCalled();
});
it("rejects unsupported model choices and fails without a rule-based fallback", async () => {
  m.call.mockResolvedValueOnce({ text: JSON.stringify({ work: [{ key: "foreign", reason: "x" }], mail: [] }) });
  expect((await POST(request(input))).status).toBe(503);
  expect(m.call).toHaveBeenCalledOnce();
});

it("constrains model output to short source references and restores canonical keys", async () => {
  m.read.mockResolvedValueOnce({ sources: [{ ...input.sources[0], key: "project:long:canonical-key", title: "Paper", evidence: {} }], schedule: [], incomplete: false });
  m.call.mockResolvedValueOnce({ text: JSON.stringify({ work: [{ key: "s0", reason: "Review the revised table." }], mail: [] }) });
  const response = await POST(request(input));
  expect(response.status).toBe(200);
  expect((await response.json()).work[0].key).toBe("project:long:canonical-key");
  const call = m.call.mock.calls[0][0];
  expect(JSON.parse(call.messages[1].content).sources[0]).toMatchObject({ key: "s0", kind: "project" });
  expect(JSON.parse(call.messages[1].content).sources[0]).not.toHaveProperty("id");
  expect(call.jsonSchema.schema.properties.work.items.properties.key.enum).toEqual(["s0"]);
});

it("reports capacity pressure without exposing provider details", async () => {
  m.route.mockRejectedValueOnce(new Error("LLM_BLOCKED: capacity_wait"));
  const response = await POST(request(input));
  expect(response.status).toBe(503);
  expect((await response.json()).code).toBe("capacity_wait");
});
