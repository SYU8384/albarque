import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ requireAuthenticatedUser: vi.fn() }));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  authApiErrorResponse: () => undefined,
}));

import { withRouteAuth } from "./route-envelope";

describe("withRouteAuth local token check", () => {
  beforeEach(() => {
    mocks.requireAuthenticatedUser.mockReset().mockResolvedValue({ id: "user-1" });
  });
  const call = async (method: string, options?: Parameters<typeof withRouteAuth>[1]) => {
    mocks.requireAuthenticatedUser.mockClear();
    await withRouteAuth(async () => Response.json({}), options)(new NextRequest("http://localhost/api/test", { method }));
    return mocks.requireAuthenticatedUser.mock.calls[0]?.[1];
  };

  it("allows the local check on reads", async () => {
    expect(await call("GET")).toEqual({ localCheck: true });
    expect(await call("HEAD")).toEqual({ localCheck: true });
  });

  it("always asks the auth service for changes to data", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(await call(method)).toEqual({ localCheck: false });
  });

  it("lets a read opt out with freshAuth", async () => {
    expect(await call("GET", { freshAuth: true })).toEqual({ localCheck: false });
  });
});
