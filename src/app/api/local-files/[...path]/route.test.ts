// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ localFetch: vi.fn(), signedIn: true }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.signedIn) throw new Error("Authentication required.");
    return { id: "00000000-0000-4000-8000-000000000001" };
  }
}));
vi.mock("@/lib/server/local-db/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/server/local-db/client")>(),
  createLocalFetch: () => mocks.localFetch
}));

import { GET } from "./route";

const params = (path: string[]) => ({ params: Promise.resolve({ path }) });

beforeEach(() => {
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  mocks.signedIn = true;
  mocks.localFetch.mockReset().mockResolvedValue(new Response("file", { headers: { "Content-Type": "text/plain" } }));
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/local-files/[...path]", () => {
  it("passes the signed link, token included, to local storage", async () => {
    const response = await GET(new NextRequest("http://localhost/api/local-files/email-attachments/u1/会議.txt?token=abc.def&download="), params(["email-attachments", "u1", "会議.txt"]));
    expect(await response.text()).toBe("file");
    expect(mocks.localFetch.mock.calls[0][0]).toBe(
      `http://albarque.local/storage/v1/object/sign/email-attachments/u1/${encodeURIComponent("会議.txt")}?token=abc.def&download=`
    );
  });

  it("answers a bad or expired link without storage details", async () => {
    mocks.localFetch.mockResolvedValue(new Response(JSON.stringify({ message: "The signature is invalid or has expired" }), { status: 400 }));
    const response = await GET(new NextRequest("http://localhost/api/local-files/email-attachments/u1/a.txt?token=x"), params(["email-attachments", "u1", "a.txt"]));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "This file link is invalid or has expired." });
  });

  it("needs the signed-in user as well as the token", async () => {
    mocks.signedIn = false;
    const response = await GET(new NextRequest("http://localhost/api/local-files/email-attachments/u1/a.txt?token=x"), params(["email-attachments", "u1", "a.txt"]));
    expect(response.status).toBe(401);
    expect(mocks.localFetch).not.toHaveBeenCalled();
  });

  it("is not served outside the desktop app", async () => {
    vi.stubEnv("ALBARQUE_DATABASE", "");
    const response = await GET(new NextRequest("http://localhost/api/local-files/email-attachments/u1/a.txt?token=x"), params(["email-attachments", "u1", "a.txt"]));
    expect(response.status).toBe(404);
    expect(mocks.localFetch).not.toHaveBeenCalled();
  });
});
