import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ pending: vi.fn(), finish: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({ withRouteAuth: (handler: (user: {id: string}, request: NextRequest) => Promise<Response>) => (request: NextRequest) => handler({ id: "owner" }, request) }));
vi.mock("@/lib/server/mail-oauth-continuation", async original => ({ ...(await original<typeof import("@/lib/server/mail-oauth-continuation")>()), mailOAuthContinuationPending: mocks.pending, finishMailOAuthContinuation: mocks.finish, cancelMailOAuthContinuation: mocks.cancel }));
import { MailAddressError } from "@/lib/server/mail-oauth-continuation";
import { GET, POST, DELETE } from "./route";
function request(method = "POST", origin = "https://app.albarque.com") {
  return new NextRequest("https://app.albarque.com/api/email/accounts/oauth/address", {
    method, headers: { origin, cookie: "om_mail_address=opaque-token", "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify({ email: "mailbox@outlook.com" }) } : {}),
  });
}
beforeEach(() => vi.resetAllMocks());
it("returns only a credential-free pending flag with no-store", async () => {
  mocks.pending.mockResolvedValue(true);
  const response = await GET(request("GET"));
  expect(await response.json()).toEqual({ pending: true });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(mocks.pending).toHaveBeenCalledWith("owner", "opaque-token");
});
it("completes without another OAuth redirect and consumes the opaque cookie", async () => {
  const response = await POST(request());
  expect(await response.json()).toEqual({ connected: true });
  expect(mocks.finish).toHaveBeenCalledWith("owner", "opaque-token", "mailbox@outlook.com");
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("set-cookie")).toContain("om_mail_address=;");
});
it.each(["POST", "DELETE"])("rejects cross-origin %s before using the pending sign-in", async method => {
  const response = await (method === "POST" ? POST : DELETE)(request(method, "https://attacker.example"));
  expect(response.status).toBe(403); expect(mocks.finish).not.toHaveBeenCalled(); expect(mocks.cancel).not.toHaveBeenCalled();
});
it("returns fixed errors, never Microsoft response bodies or credentials", async () => {
  mocks.finish.mockRejectedValue(new Error("PRIVATE-TOKEN"));
  const response = await POST(request());
  expect(await response.json()).toEqual({ code: "unavailable" });
});
it("expires the continuation cookie when its server claim is expired or unavailable", async () => {
  mocks.finish.mockRejectedValue(new MailAddressError("expired"));
  const response = await POST(request());
  expect(response.status).toBe(409); expect(await response.json()).toEqual({ code: "expired" });
  expect(response.headers.get("set-cookie")).toContain("om_mail_address=;");
});
it("cancels the owned pending sign-in and clears its cookie", async () => {
  const response = await DELETE(request("DELETE"));
  expect(mocks.cancel).toHaveBeenCalledWith("owner", "opaque-token");
  expect(await response.json()).toEqual({ cancelled: true });
  expect(response.headers.get("set-cookie")).toContain("om_mail_address=;");
});