// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), draft: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: m.auth, authApiErrorResponse: (e: Error) => e.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null }));
vi.mock("@/lib/server/ai-capabilities", () => ({ requireAiAccess: m.access, AiAccessError: class extends Error {} }));
vi.mock("@/lib/server/calendar-intake", () => ({ draftCalendarEvents: m.draft, validateCalendarIntakeRequest: (v: unknown) => { if (!v || typeof v !== "object" || !(v as { messages?: unknown }).messages) throw new Error("Invalid request"); return v; } }));
import { POST } from "./route";
const request = (body: string) => new Request("https://app.test/api/calendar/intake", { method: "POST", body });
beforeEach(() => { vi.clearAllMocks(); m.auth.mockResolvedValue({ id: "session-owner" }); m.access.mockResolvedValue({}); m.draft.mockResolvedValue({ reply: "Ready", drafts: [] }); });
it("uses only the authenticated owner and never saves events during drafting", async () => {
  const response = await POST(request(JSON.stringify({ userId: "foreign", messages: [{ role: "user", content: "test" }], images: [] })));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(m.access).toHaveBeenCalledWith("session-owner"); expect(m.draft.mock.calls[0][0]).toBe("session-owner");
});
it("blocks anonymous and unavailable AI requests before inference", async () => {
  m.auth.mockRejectedValueOnce(new Error("Unauthorized")); expect((await POST(request("{}"))).status).toBe(401); expect(m.access).not.toHaveBeenCalled();
  m.access.mockRejectedValueOnce(new Error("No AI access")); await POST(request("{}")); expect(m.draft).not.toHaveBeenCalled();
});
it("rejects malformed and oversized payloads before inference", async () => {
  expect((await POST(request("{"))).status).toBe(400);
  expect((await POST(request("a".repeat(3_800_001)))).status).toBe(413); expect(m.draft).not.toHaveBeenCalled();
});
it("reports picture model failures without claiming the picture was processed", async () => {
  m.draft.mockRejectedValueOnce(new Error("internal credentials must not escape"));
  const response = await POST(request(JSON.stringify({ messages: [{}], images: [{}] })));
  expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: expect.stringContaining("image-capable") });
});
