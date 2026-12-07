import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { LocalAiError } from "@/lib/server/local-ai";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/local-ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/server/local-ai")>(),
  readLocalAiStatus: mocks.read, saveLocalAiProvider: mocks.save, removeLocalAiProvider: mocks.remove,
}));
beforeEach(() => { Object.values(mocks).forEach((mock) => mock.mockReset()); mocks.auth.mockResolvedValue({ id: "local" }); });
const url = "http://localhost:3000/api/workspace/ai-provider";

it("returns the status without caching", async () => {
  mocks.read.mockResolvedValue({ configured: false });
  const { GET } = await import("./route");
  const response = await GET(new NextRequest(url));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ configured: false });
});

it("answers 404 outside the desktop app, so the settings card hides", async () => {
  mocks.read.mockRejectedValue(new LocalAiError("not_desktop"));
  const { GET } = await import("./route");
  const response = await GET(new NextRequest(url));
  expect(response.status).toBe(404);
});

it("passes only the known fields to save, and reports a rejected key as 422", async () => {
  mocks.save.mockRejectedValue(new LocalAiError("authentication_failed"));
  const { PUT } = await import("./route");
  const response = await PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ provider: "openai", model: "m", apiKey: "k", extra: "x" }) }));
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "authentication_failed" });
  expect(mocks.save).toHaveBeenCalledWith({ provider: "openai", model: "m", apiKey: "k", baseUrl: undefined });
});

it("reports an unreachable provider as 503 and bad input as 400", async () => {
  const { PUT } = await import("./route");
  mocks.save.mockRejectedValueOnce(new LocalAiError("unreachable"));
  expect((await PUT(new NextRequest(url, { method: "PUT", body: "{}" }))).status).toBe(503);
  expect((await PUT(new NextRequest(url, { method: "PUT", body: "not json" }))).status).toBe(400);
});

it("removes the provider", async () => {
  const { DELETE } = await import("./route");
  const response = await DELETE(new NextRequest(url, { method: "DELETE" }));
  expect(response.status).toBe(200);
  expect(mocks.remove).toHaveBeenCalledOnce();
});

it("refuses a caller who is not signed in", async () => {
  mocks.auth.mockRejectedValue(new Error("Authentication required"));
  const { DELETE } = await import("./route");
  const response = await DELETE(new NextRequest(url, { method: "DELETE" }));
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mocks.remove).not.toHaveBeenCalled();
});
