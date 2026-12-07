import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ begin: vi.fn() }));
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
vi.mock("@/lib/server/mail-oauth", async original => ({ ...(await original<typeof import("@/lib/server/mail-oauth")>()), beginMailOAuth: mocks.begin }));
import { MailOAuthError } from "@/lib/server/mail-oauth";
import { MailAccountError } from "@/lib/server/mail-accounts";
import { GET } from "./route";
describe("account OAuth entry feedback", () => {
  beforeEach(() => vi.clearAllMocks());
  it("returns missing setup to settings without exposing an API error page", async () => {
    mocks.begin.mockImplementation(() => {
      throw new MailAccountError("OAuth application setup is required.", 503);
    });
    const response = await GET(
      new NextRequest(
        "https://app.albarque.com/api/email/accounts/oauth/authorize?provider=outlook",
      ),
    );
    expect(response.headers.get("location")).toBe(
      "https://app.albarque.com/settings/email?mail_oauth=setup_required",
    );
  });
  it("keeps the encrypted state cookie server-only", async () => {
    mocks.begin.mockReturnValue({
      url: "https://accounts.google.com/authorize",
      cookie: "encrypted-state",
    });
    const response = await GET(
      new NextRequest(
        "https://app.albarque.com/api/email/accounts/oauth/authorize?provider=gmail",
      ),
    );
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).toContain("SameSite=lax");
  });
  it.each(["gmail", "outlook"])("carries chosen new-account preferences into %s authorization state", async provider => {
    mocks.begin.mockReturnValue({ url: "https://accounts.example.invalid/authorize", cookie: "encrypted-state" });
    await GET(new NextRequest(`https://app.albarque.com/api/email/accounts/oauth/authorize?provider=${provider}&enabled=false&aiEnabled=true`));
    expect(mocks.begin).toHaveBeenCalledWith("owner", provider, "https://app.albarque.com", undefined, { enabled: false, aiEnabled: true });
  });
  it("forwards readOnly=true for least-privilege Outlook authorization", async () => {
    mocks.begin.mockReturnValue({ url: "https://accounts.example.invalid/authorize", cookie: "encrypted-state" });
    await GET(new NextRequest("https://app.albarque.com/api/email/accounts/oauth/authorize?provider=outlook&readOnly=true"));
    expect(mocks.begin).toHaveBeenCalledWith("owner", "outlook", "https://app.albarque.com", undefined, { enabled: true, aiEnabled: false, readOnly: true });
  });
});

it.each(["configuration_required", "disabled"] as const)("returns a safe %s outcome", async outcome => {
  mocks.begin.mockImplementation(() => { throw new MailOAuthError(outcome, 503); });
  const response = await GET(new NextRequest("https://app.albarque.com/api/email/accounts/oauth/authorize?provider=outlook"));
  expect(response.headers.get("location")).toBe(`https://app.albarque.com/settings/email?mail_oauth=${outcome}`);
});
