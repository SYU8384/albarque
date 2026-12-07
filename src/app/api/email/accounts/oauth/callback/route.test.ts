import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ complete: vi.fn(), count: vi.fn() }));
vi.mock("@/lib/server/mail-accounts", async (original) => ({
  ...(await original<typeof import("@/lib/server/mail-accounts")>()),
  countMailAccounts: mocks.count,
}));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth:
    (
      handler: (
        user: { id: string },
        request: NextRequest,
      ) => Promise<Response>,
    ) =>
    (request: NextRequest) =>
      handler({ id: "owner" }, request),
}));
vi.mock("@/lib/server/mail-oauth", async (original) => ({
  ...(await original<typeof import("@/lib/server/mail-oauth")>()),
  completeMailOAuth: mocks.complete,
}));
import { MailOAuthError, MailOAuthAddressRequired } from "@/lib/server/mail-oauth";
import { mailOAuthMessage } from "@/lib/email-provider-setup";
import { GET } from "./route";
describe("safe callback recovery", () => {
  beforeEach(() => vi.resetAllMocks());
  it.each([
    "session_expired",
    "configuration_required",
    "authorization_failed",
    "identity_failed",
    "account_save_failed",
    "offline_access_required",
  ] as const)(
    "redirects with a localized, credential-free %s outcome",
    async (outcome) => {
      mocks.complete.mockRejectedValueOnce(new MailOAuthError(outcome));
      const response = await GET(
        new NextRequest(
          "https://app.albarque.com/api/email/accounts/oauth/callback?code=PRIVATE-CODE&state=PRIVATE-STATE",
        ),
      );
      expect(response.headers.get("location")).toBe(
        `https://app.albarque.com/settings/email?mail_oauth=${outcome}`,
      );
      expect(response.headers.get("set-cookie")).toContain("om_mail_oauth=;");
      expect(response.headers.get("set-cookie")).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
      for (const zh of [false, true])
        expect(mailOAuthMessage(outcome, zh)).not.toBe(
          mailOAuthMessage("error", zh),
        );
    },
  );
  it("never returns arbitrary exception details", async () => {
    mocks.complete.mockRejectedValueOnce(
      new Error("PRIVATE-TOKEN-DATABASE-DETAIL"),
    );
    const response = await GET(
      new NextRequest(
        "https://app.albarque.com/api/email/accounts/oauth/callback?code=PRIVATE-CODE",
      ),
    );
    expect(response.headers.get("location")).toBe(
      "https://app.albarque.com/settings/email?mail_oauth=error",
    );
  });
});

it("asks for an address with only an opaque HttpOnly continuation cookie after sign-in", async () => {
  mocks.complete.mockRejectedValueOnce(new MailOAuthAddressRequired("opaque-continuation"));
  const response = await GET(new NextRequest("https://app.albarque.com/api/email/accounts/oauth/callback?code=PRIVATE-CODE&state=STATE"));
  expect(response.headers.get("location")).toBe("https://app.albarque.com/settings/email?mail_oauth=address_required");
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toContain("om_mail_address=opaque-continuation");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Path=/api/email/accounts/oauth/address");
  expect(cookie).toContain("Max-Age=600");
  expect(cookie).not.toMatch(/PRIVATE|access_token|refresh_token/);
});
it("clears any older address continuation when the new sign-in connects directly", async () => {
  mocks.complete.mockResolvedValueOnce("saved-account");
  const response = await GET(new NextRequest("https://app.albarque.com/api/email/accounts/oauth/callback?code=CODE&state=STATE"));
  expect(response.headers.get("location")).toContain("mail_oauth=connected");
  expect(response.headers.get("set-cookie")).toContain("om_mail_address=;");
});
it("sends a first mailbox to Today and later ones back to settings", async () => {
  const call = () => GET(new NextRequest("https://app.albarque.com/api/email/accounts/oauth/callback?code=CODE&state=STATE"));
  mocks.complete.mockResolvedValue("saved-account");
  mocks.count.mockResolvedValueOnce(1);
  expect((await call()).headers.get("location")).toBe("https://app.albarque.com/today?mail_oauth=connected");
  mocks.count.mockResolvedValueOnce(2);
  expect((await call()).headers.get("location")).toBe("https://app.albarque.com/settings/email?mail_oauth=connected");
  mocks.count.mockRejectedValueOnce(new Error("db down"));
  expect((await call()).headers.get("location")).toBe("https://app.albarque.com/settings/email?mail_oauth=connected");
  expect(mocks.count).toHaveBeenCalledWith("owner");
});