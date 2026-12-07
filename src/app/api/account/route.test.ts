// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ deleteUserAccount: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: Function) => (request: NextRequest) => handler({ id: "owner" }, request),
}));
vi.mock("@/lib/server/account-erasure", () => ({
  deleteUserAccount: mocks.deleteUserAccount,
}));

import { DELETE } from "./route";

describe("DELETE /api/account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteUserAccount.mockResolvedValue(undefined);
  });

  it("rejects missing or mismatched confirmation strings", async () => {
    const res = await DELETE(
      new NextRequest("https://app.albarque.com/api/account", {
        method: "DELETE",
        body: JSON.stringify({ confirm: "DELETE" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(mocks.deleteUserAccount).not.toHaveBeenCalled();
  });

  it("erases the authenticated user account on exact DELETE ACCOUNT confirmation", async () => {
    const res = await DELETE(
      new NextRequest("https://app.albarque.com/api/account", {
        method: "DELETE",
        body: JSON.stringify({ confirm: "DELETE ACCOUNT" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.deleteUserAccount).toHaveBeenCalledWith("owner");
  });
});
