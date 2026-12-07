import { beforeEach, describe, expect, it, vi } from "vitest";

const requireUser = vi.hoisted(() => vi.fn());
const createFeedback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireUser,
  authApiErrorResponse: (error: unknown) => error instanceof Error && error.name === "AuthRequiredError" ? { status: 401, body: { error: error.message } } : undefined,
}));
vi.mock("@/lib/server/product-feedback", () => ({
  createProductFeedback: createFeedback,
  productFeedbackErrorStatus: () => undefined,
}));

describe("POST /api/feedback", () => {
  beforeEach(() => { requireUser.mockReset(); createFeedback.mockReset(); });

  it("requires a signed-in user", async () => {
    requireUser.mockRejectedValue(Object.assign(new Error("Authentication required."), { name: "AuthRequiredError" }));
    const { POST } = await import("./route");
    const response = await POST(new Request("http://localhost/api/feedback", { method: "POST", body: new FormData() }) as never);
    expect(response.status).toBe(401);
  });

  it("submits images and automatic browser context through the server", async () => {
    requireUser.mockResolvedValue({ id: "user-1" });
    createFeedback.mockResolvedValue({ id: "feedback-1" });
    const form = new FormData();
    form.set("category", "bug"); form.set("message", "The editor freezes.");
    form.set("clientContext", JSON.stringify({ path: "/inbox", viewport: "390x844" }));
    form.append("images", new File(["img"], "screen.png", { type: "image/png" }));
    const { POST } = await import("./route");
    const response = await POST({ formData: async () => form, headers: new Headers() } as never);
    expect(response.status).toBe(201);
    expect(createFeedback).toHaveBeenCalledWith("user-1", expect.objectContaining({
      category: "bug", message: "The editor freezes.", attachments: [],
      clientContext: { path: "/inbox", viewport: "390x844" },
    }));
  });
});
