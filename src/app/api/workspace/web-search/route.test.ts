import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { WebSearchError } from "@/lib/server/local-web-search";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/local-web-search", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/server/local-web-search")>(),
  readWebSearchStatus: mocks.read, saveWebSearchKey: mocks.save, removeWebSearchKey: mocks.remove,
}));
beforeEach(() => { Object.values(mocks).forEach((mock) => mock.mockReset()); mocks.auth.mockResolvedValue({ id: "local" }); });
const url = "http://localhost:3000/api/workspace/web-search";
const none = { mode: "none", keyProvider: null, keyHint: null };

it("returns which search is in use, without caching", async () => {
  mocks.read.mockResolvedValue({ mode: "openai", keyProvider: null, keyHint: null });
  const { GET } = await import("./route");
  const response = await GET(new NextRequest(url));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ mode: "openai", keyProvider: null, keyHint: null });
});

it("answers 404 outside the desktop app, so the settings card hides", async () => {
  mocks.read.mockRejectedValue(new WebSearchError("not_desktop"));
  const { GET } = await import("./route");
  expect((await GET(new NextRequest(url))).status).toBe(404);
});

it("passes only the provider and key to save", async () => {
  mocks.save.mockResolvedValue({ mode: "key", keyProvider: "brave", keyHint: "…1234" });
  const { PUT } = await import("./route");
  const response = await PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ provider: "brave", apiKey: "k", extra: "x" }) }));
  expect(response.status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith({ provider: "brave", apiKey: "k" });
});

it("maps failed saves to status codes", async () => {
  const { PUT } = await import("./route");
  const put = () => PUT(new NextRequest(url, { method: "PUT", body: "{}" }));
  for (const [code, status] of [["invalid_key", 400], ["authentication_failed", 422], ["rate_limited", 503], ["unreachable", 503]] as const) {
    mocks.save.mockRejectedValueOnce(new WebSearchError(code));
    const response = await put();
    expect(response.status, code).toBe(status);
    expect(await response.json()).toEqual({ error: code });
  }
});

it("removes the key", async () => {
  mocks.remove.mockResolvedValue(none);
  const { DELETE } = await import("./route");
  const response = await DELETE(new NextRequest(url, { method: "DELETE" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(none);
});
