import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  save: vi.fn(),
  list: vi.fn(),
  backfill: vi.fn(),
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
vi.mock("@/lib/server/mail-accounts", async (original) => ({
  ...(await original<typeof import("@/lib/server/mail-accounts")>()),
  saveMailAccount: mocks.save,
  listMailAccounts: mocks.list,
  backfillLegacyMailAccounts: mocks.backfill,
}));
vi.mock("@/lib/server/mail-adapters", async (original) => ({
  ...(await original<typeof import("@/lib/server/mail-adapters")>()),
  verifyImapSmtp: mocks.verify,
}));
vi.mock("@/lib/server/mail-account-defaults", () => ({ getPrimaryMailAccountId: async () => null }));
import { GET, POST } from "./route";
import { MAIL_PRESETS } from "@/lib/email-accounts";
import { MailVerificationError } from "@/lib/server/mail-adapters";
describe("account setup API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", "true");
    mocks.verify.mockResolvedValue(undefined);
    mocks.save.mockResolvedValue("account-id");
    mocks.list.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each(["yahoo", "yahoo_japan", "qq", "126"] as const)(
    "verifies and persists %s with preset credentials and reconnect identity",
    async (provider) => {
      const response = await POST(
        new NextRequest("https://app.albarque.com/api/email/accounts", {
          method: "POST",
          body: JSON.stringify({
            provider,
            email: "owner@example.com",
            password: "fixture-secret",
            accountId: "existing-id",
          }),
        }),
      );
      expect(await response.json()).toEqual({ id: "account-id" });
      expect(mocks.verify).toHaveBeenCalledWith({
        ...MAIL_PRESETS[provider],
        username: "owner@example.com",
        password: "fixture-secret",
      });
      expect(mocks.save).toHaveBeenCalledWith(
        "owner",
        provider,
        "owner@example.com",
        expect.objectContaining({ password: "fixture-secret" }),
        "existing-id",
        { enabled: true, aiEnabled: false },
      );
    },
  );
  it.each(["qq", "126"] as const)("removes copied whitespace from %s authorization codes before verification and storage", async (provider) => {
    await POST(new NextRequest("https://app.albarque.com/api/email/accounts", {
      method: "POST",
      body: JSON.stringify({ provider, email: `owner@${provider}.com`, password: " abcd efgh ijkl mnop\n" }),
    }));
    expect(mocks.verify).toHaveBeenCalledWith({
      imapHost: `imap.${provider}.com`, imapPort: 993,
      smtpHost: `smtp.${provider}.com`, smtpPort: 465,
      username: `owner@${provider}.com`, password: "abcdefghijklmnop",
    });
    expect(mocks.save).toHaveBeenCalledWith("owner", provider, `owner@${provider}.com`,
      expect.objectContaining({ password: "abcdefghijklmnop" }), undefined,
      { enabled: true, aiEnabled: false });
  });
  it("never saves an account after failed receiving or sending verification", async () => {
    mocks.verify.mockRejectedValue(new MailVerificationError("sending_auth"));
    await expect(
      POST(
        new NextRequest("https://app.albarque.com/api/email/accounts", {
          method: "POST",
          body: JSON.stringify({
            provider: "yahoo",
            email: "owner@yahoo.com",
            password: "fixture-secret",
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "sending_auth" });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("advertises independent sending only in enabled deployments", async () => {
    vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP", "true");
    const request = new NextRequest("https://app.albarque.com/api/email/accounts");
    expect((await (await GET(request)).json()).independentSmtp).toBe(true);
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    expect((await (await GET(request)).json()).independentSmtp).toBeUndefined();
  });
  it("returns only account summaries and provider availability", async () => {
    vi.stubEnv("MICROSOFT_CLIENT_ID", "");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "");
    const response = await GET(
      new NextRequest("https://app.albarque.com/api/email/accounts"),
    );
    const body = await response.json();
    expect(body.providers.outlook).toEqual({
      available: false,
      reason: "configuration_required",
    });
    expect(body.providers.yahoo_japan).toEqual({ available: true });
    expect(Object.keys(body).sort()).toEqual([
      "accounts",
      "additionalProviders",
      "enabled",
      "primaryAccountId",
      "providers",
    ]);
  });
});
