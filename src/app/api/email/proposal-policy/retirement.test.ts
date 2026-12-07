import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "./route";
import { POST as preview } from "./preview/route";
import { POST as backfill } from "../proposals/backfill/route";
import { requireAuthenticatedUser, authApiErrorResponse } from "@/lib/server/supabase-server";

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn(),
  authApiErrorResponse: vi.fn()
}));
vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => { throw new Error("Retired endpoints must not access the database"); }
}));

const routes = [
  ["GET", "/api/email/proposal-policy", GET],
  ["PUT", "/api/email/proposal-policy", PUT],
  ["POST", "/api/email/proposal-policy/preview", preview],
  ["POST", "/api/email/proposals/backfill", backfill]
] as const;

beforeEach(() => {
  vi.mocked(requireAuthenticatedUser).mockReset().mockResolvedValue({ id: "user-1" } as never);
  vi.mocked(authApiErrorResponse).mockReset();
});

describe.each(routes)("retired %s %s", (method, path, handler) => {
  it("returns 410 without parsing input, accessing data or scheduling work", async () => {
    // Invalid JSON deliberately verifies that retirement never parses old inputs.
    const request = new NextRequest(`http://localhost${path}`, {
      method, ...(method === "GET" ? {} : { body: "invalid json" })
    });
    const response = await handler(request);
    expect(requireAuthenticatedUser).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: expect.stringContaining("retired") });
  });

  it("still requires authentication", async () => {
    const error = new Error("Authentication required");
    vi.mocked(requireAuthenticatedUser).mockRejectedValueOnce(error);
    vi.mocked(authApiErrorResponse).mockReturnValueOnce({ status: 401, body: { error: error.message } });
    const response = await handler(new NextRequest(`http://localhost${path}`, { method }));
    expect(response.status).toBe(401);
    expect(authApiErrorResponse).toHaveBeenCalledWith(error);
  });
});
