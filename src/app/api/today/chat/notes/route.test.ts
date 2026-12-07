// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ auth: vi.fn(), extract: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: m.auth, authApiErrorResponse: (e: Error) => e.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null }));
vi.mock("@/lib/server/sent-review-attachments", () => ({ extractReviewAttachment: m.extract }));
import { POST } from "./route";
const request = (name = "notes.md") => { const form = new FormData(); form.set("file", new File(["notes"], name)); return new Request("https://app.test/api/today/chat/notes", { method: "POST", body: form }); };
beforeEach(() => { vi.resetAllMocks(); m.auth.mockResolvedValue({ id: "owner" }); m.extract.mockResolvedValue({ status: "read", truncated: false, sections: [{ location: "Notes", text: "Review the results" }] }); });
it("extracts notes without storing the attachment", async () => { const result = await POST(request()); expect(result.status).toBe(200); expect(result.headers.get("cache-control")).toBe("no-store"); expect(await result.json()).toEqual({ filename: "notes.md", text: "Notes\nReview the results" }); });
it("rejects unsupported and incomplete documents", async () => { expect((await POST(request("notes.exe"))).status).toBe(400); expect(m.extract).not.toHaveBeenCalled(); m.extract.mockResolvedValue({ status: "read", truncated: true }); expect((await POST(request())).status).toBe(422); });
it("requires authentication before reading notes", async () => { m.auth.mockRejectedValue(new Error("Unauthorized")); expect((await POST(request())).status).toBe(401); expect(m.extract).not.toHaveBeenCalled(); });
