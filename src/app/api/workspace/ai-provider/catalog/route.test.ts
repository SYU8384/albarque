import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: auth, authApiErrorResponse: () => undefined }));
beforeEach(() => { auth.mockReset(); auth.mockResolvedValue({ id: "local" }); vi.stubEnv("ALBARQUE_DESKTOP", "1"); });
afterEach(() => { vi.unstubAllEnvs(); });
const url = "http://localhost:3000/api/workspace/ai-provider/catalog";

it("lists providers without their models", async () => {
  const { GET } = await import("./route");
  const body = await (await GET(new NextRequest(url))).json();
  expect(body.source).toBe("https://models.dev");
  expect(body.providers[0]).toMatchObject({ id: "openai", name: "OpenAI" });
  expect(body.providers[0].models).toBeUndefined();
  expect(body.providers.find((p: { id: string }) => p.id === "opencode-go").modelCount).toBeGreaterThan(0);
});

it("lists one provider's models", async () => {
  const { GET } = await import("./route");
  const body = await (await GET(new NextRequest(`${url}?provider=opencode-go`))).json();
  expect(body.models.length).toBeGreaterThan(0);
  expect(Object.keys(body.models[0])).toEqual(expect.arrayContaining(["id", "name", "toolCall"]));
  expect(body.models[0].baseUrl).toBeUndefined();
  expect((await GET(new NextRequest(`${url}?provider=nope`))).status).toBe(404);
});

it("gives each model's price and the recommended model", async () => {
  const { GET } = await import("./route");
  const body = await (await GET(new NextRequest(`${url}?provider=deepseek`))).json();
  expect(body.recommended).toBe("deepseek-flash");
  expect(body.models.find((m: { id: string }) => m.id === "deepseek-flash").cost).toEqual({ input: expect.any(Number), output: expect.any(Number) });
});

it("is only in the desktop app", async () => {
  vi.stubEnv("ALBARQUE_DESKTOP", "");
  const { GET } = await import("./route");
  expect((await GET(new NextRequest(url))).status).toBe(404);
});
