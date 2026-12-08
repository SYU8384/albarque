import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const service = vi.hoisted(() => ({
  requireMailAccounts: vi.fn(),
  saveMailAccount: vi.fn(),
  defer: vi.fn(),
}));
vi.mock("./mail-accounts", async (original) => ({
  ...(await original<typeof import("./mail-accounts")>()),
  ...service,
}));
vi.mock("./mail-oauth-continuation", () => ({ createMailOAuthContinuation: service.defer }));
import {
  beginMailOAuth,
  completeMailOAuth,
  MailOAuthError,
} from "./mail-oauth";
import { decryptSecret, encryptSecret } from "./secret-crypto";
describe("account OAuth binding", () => {
  beforeEach(() => {
    vi.stubEnv(
      "ALBARQUE_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
    );
    vi.stubEnv("GOOGLE_CLIENT_ID", "google-client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
    vi.stubEnv("MICROSOFT_CLIENT_ID", "microsoft-client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "microsoft-secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.albarque.com");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it.each(["gmail", "outlook"] as const)(
    "uses PKCE and encrypted, owner-bound state for %s",
    (provider) => {
      const started = beginMailOAuth(
        "owner",
        provider,
        "https://app.albarque.com",
      );
      const url = new URL(started.url);
      const state = JSON.parse(decryptSecret(started.cookie));
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("state")).toBe(state.nonce);
      expect(started.cookie).not.toContain(state.verifier);
      expect(url.searchParams.get("redirect_uri")).toBe(
        "https://app.albarque.com/api/email/accounts/oauth/callback",
      );
    },
  );
  it("rejects an untrusted callback origin", () =>
    expect(() =>
      beginMailOAuth("owner", "gmail", "https://attacker.example"),
    ).toThrow("origin"));
  it("rejects a different signed-in owner before token exchange", async () => {
    const started = beginMailOAuth(
      "owner",
      "gmail",
      "https://app.albarque.com",
    );
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      completeMailOAuth(
        "other",
        started.cookie,
        new URL(started.url).searchParams.get("state")!,
        "code",
      ),
    ).rejects.toThrow("expired");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects expired state", async () => {
    const started = beginMailOAuth(
      "owner",
      "gmail",
      "https://app.albarque.com",
    );
    const state = JSON.parse(decryptSecret(started.cookie));
    state.issuedAt -= 700000;
    await expect(
      completeMailOAuth(
        "owner",
        encryptSecret(JSON.stringify(state)),
        state.nonce,
        "code",
      ),
    ).rejects.toThrow("expired");
  });
});

describe("safe OAuth outcome classification", () => {
  beforeEach(() => {
    vi.stubEnv(
      "ALBARQUE_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
    );
    vi.stubEnv("MICROSOFT_CLIENT_ID", "client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.albarque.com");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });
  it.each([
    ["90094", "admin_consent_required"],
    ["65001", "cancelled"],
    ["", "cancelled"],
  ])(
    "maps Microsoft error %s only after validating state",
    async (codes, outcome) => {
      const started = beginMailOAuth(
        "owner",
        "outlook",
        "https://app.albarque.com",
      );
      const nonce = new URL(started.url).searchParams.get("state")!;
      await expect(
        completeMailOAuth("owner", started.cookie, nonce, "", {
          error: "access_denied",
          codes,
        }),
      ).rejects.toMatchObject({ outcome });
      await expect(
        completeMailOAuth("other", started.cookie, nonce, "", {
          error: "access_denied",
          codes,
        }),
      ).rejects.toThrow("expired");
    },
  );
  it("reports missing operator setup distinctly", () => {
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "");
    expect(() =>
      beginMailOAuth("owner", "outlook", "https://app.albarque.com"),
    ).toThrow(MailOAuthError);
    try {
      beginMailOAuth("owner", "outlook", "https://app.albarque.com");
    } catch (error) {
      expect(error).toMatchObject({
        outcome: "configuration_required",
        status: 503,
      });
    }
  });
});

describe("actionable callback failures", () => {
  beforeEach(() => {
    vi.stubEnv(
      "ALBARQUE_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
    );
    vi.stubEnv("MICROSOFT_CLIENT_ID", "client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.albarque.com");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });
  function attempt() {
    const started = beginMailOAuth(
      "owner",
      "outlook",
      "https://app.albarque.com",
    );
    return () =>
      completeMailOAuth(
        "owner",
        started.cookie,
        new URL(started.url).searchParams.get("state")!,
        "test-code",
      );
  }
  it.each([
    ["invalid_client", [7000215], "configuration_required"],
    ["invalid_client", [7000222], "configuration_required"],
    ["invalid_grant", [90094], "admin_consent_required"],
    ["invalid_grant", [70000], "authorization_failed"],
  ])(
    "classifies token rejection %s/%j without exposing its response",
    async (error, error_codes, outcome) => {
      const fetch = vi.fn().mockResolvedValue(
        Response.json(
          {
            error,
            error_codes,
            error_description: "PRIVATE-PROVIDER-DETAIL",
          },
          { status: 400 },
        ),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(attempt()()).rejects.toMatchObject({ outcome });
      expect(service.saveMailAccount).not.toHaveBeenCalled();
    },
  );
  it("identifies a missing or expired session before contacting Microsoft", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      completeMailOAuth("owner", "", "nonce", "test-code"),
    ).rejects.toMatchObject({ outcome: "session_expired" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("distinguishes identity lookup failure from account persistence failure", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          access_token: "test-access",
          refresh_token: "test-refresh",
          expires_in: 3600,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { message: "PRIVATE" } }, { status: 403 }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(attempt()()).rejects.toMatchObject({
      outcome: "identity_failed",
    });
    expect(service.saveMailAccount).not.toHaveBeenCalled();
    fetch
      .mockResolvedValueOnce(
        Response.json({
          access_token: "test-access",
          refresh_token: "test-refresh",
          expires_in: 3600,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ id: "subject", mail: "mailbox@outlook.com" }),
      );
    service.saveMailAccount.mockRejectedValueOnce(
      new Error("PRIVATE-DATABASE-DETAIL"),
    );
    await expect(attempt()()).rejects.toMatchObject({
      outcome: "account_save_failed",
    });
  });
  it("retains the same-account reconnect binding on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            access_token: "test-access",
            refresh_token: "test-refresh",
            expires_in: 3600,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ id: "subject", mail: "mailbox@outlook.com" }),
        ),
    );
    service.saveMailAccount.mockResolvedValueOnce("existing-account");
    const started = beginMailOAuth(
      "owner",
      "outlook",
      "https://app.albarque.com",
      "existing-account",
      undefined,
    );
    await expect(
      completeMailOAuth(
        "owner",
        started.cookie,
        new URL(started.url).searchParams.get("state")!,
        "test-code",
      ),
    ).resolves.toBe("existing-account");
    expect(service.saveMailAccount).toHaveBeenCalledWith(
      "owner",
      "outlook",
      "mailbox@outlook.com",
      expect.objectContaining({ subject: "subject" }),
      "existing-account",
      undefined,
    );
  });
});

describe("Outlook read-only consent", () => {
  beforeEach(() => {
    vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("MICROSOFT_CLIENT_ID", "microsoft-client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "microsoft-secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.albarque.com");
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
  async function connect(readOnly: boolean | undefined) {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: readOnly ? "https://graph.microsoft.com/Mail.Read" : "https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send" }))
      .mockResolvedValueOnce(Response.json({ id: "subject", mail: "mailbox@outlook.com" })));
    service.saveMailAccount.mockResolvedValueOnce("account");
    const started = beginMailOAuth("owner", "outlook", "https://app.albarque.com", undefined, readOnly === undefined ? undefined : { readOnly });
    await completeMailOAuth("owner", started.cookie, new URL(started.url).searchParams.get("state")!, "code");
    return { scope: new URL(started.url).searchParams.get("scope"), credentials: service.saveMailAccount.mock.calls.at(-1)![3] };
  }
  it("asks only for Mail.Read and keeps the choice with the credentials", async () => {
    const { scope, credentials } = await connect(true);
    expect(scope).toContain("Mail.Read");
    expect(scope).not.toContain("Mail.Send");
    expect(credentials).toMatchObject({ readOnly: true });
  });
  it("stores no read-only marker for a full connection", async () => {
    const { scope, credentials } = await connect(false);
    expect(scope).toContain("Mail.Send");
    expect(credentials).not.toHaveProperty("readOnly");
  });
});

describe("Microsoft mailbox address resolution", () => {
  beforeEach(() => {
    service.defer.mockResolvedValue("opaque-continuation");
    vi.stubEnv(
      "ALBARQUE_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
    );
    vi.stubEnv("MICROSOFT_CLIENT_ID", "client");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.albarque.com");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });
  function start() {
    const started = beginMailOAuth(
      "owner",
      "outlook",
      "https://app.albarque.com",
      "existing-account",
      undefined,
    );
    return () =>
      completeMailOAuth(
        "owner",
        started.cookie,
        new URL(started.url).searchParams.get("state")!,
        "test-code",
      );
  }
  function graph(profile: unknown) {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          access_token: "test-access",
          refresh_token: "test-refresh",
          expires_in: 3600,
        }),
      )
      .mockResolvedValueOnce(Response.json(profile));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }
  it("continues to the email prompt only after Microsoft sign-in omits the address", async () => {
    graph({ id: "graph-subject", mail: null, userPrincipalName: "phone-identifier" })
      .mockResolvedValueOnce(Response.json({ sub: "oidc-subject" }));
    await expect(start()()).rejects.toMatchObject({ outcome: "address_required", continuation: expect.any(String) });
    expect(service.saveMailAccount).not.toHaveBeenCalled();
    expect(service.defer).toHaveBeenCalledWith(expect.objectContaining({
      userId: "owner", subject: "graph-subject", accountId: "existing-account",
      credentials: expect.objectContaining({ accessToken: "test-access", refreshToken: "test-refresh", subject: "graph-subject" }),
    }));
  });
  it("uses a valid principal email when mail contains a non-email identifier", async () => {
    const fetch = graph({
      id: "graph-subject",
      mail: "phone-identifier",
      userPrincipalName: "mailbox@outlook.com",
    });
    service.saveMailAccount.mockResolvedValueOnce("existing-account");
    await expect(start()()).resolves.toBe("existing-account");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(service.saveMailAccount).toHaveBeenCalledWith(
      "owner",
      "outlook",
      "mailbox@outlook.com",
      expect.objectContaining({ subject: "graph-subject" }),
      "existing-account",
      undefined,
    );
  });
  it("resolves a missing identity email from the primary mailbox SMTP proxy", async () => {
    const fetch = graph({
      id: "graph-subject",
      mail: null,
      userPrincipalName: "phone-identifier",
      proxyAddresses: ["smtp:secondary@outlook.com", "SMTP:primary@outlook.com"],
    });
    fetch.mockResolvedValueOnce(Response.json({ sub: "oidc-subject" }));
    service.saveMailAccount.mockResolvedValueOnce("existing-account");
    await expect(start()()).resolves.toBe("existing-account");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toBe(
      "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName,proxyAddresses,displayName",
    );
    expect(service.saveMailAccount).toHaveBeenCalledWith(
      "owner",
      "outlook",
      "primary@outlook.com",
      expect.objectContaining({ subject: "graph-subject" }),
      "existing-account",
      undefined,
    );
  });
  it.each([
    ["smtp:secondary@outlook.com"],
    ["SMTP:phone-identifier"],
    ["SMTP:first@outlook.com", "SMTP:second@outlook.com"],
    "SMTP:primary@outlook.com",
    [null, 42, { address: "SMTP:untrusted@outlook.com" }],
  ].map((proxyAddresses) => ({ proxyAddresses })))("never infers a mailbox from ambiguous or non-primary proxies: %j",
    async ({ proxyAddresses }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    graph({ id: "graph-subject", proxyAddresses }).mockResolvedValueOnce(
      Response.json({ sub: "oidc-subject" }),
    );
    await expect(start()()).rejects.toMatchObject({ outcome: "address_required" });
    expect(service.saveMailAccount).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("@outlook.com");
    },
  );
  it("resolves phone-based identities using Microsoft's authenticated email claim", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = graph({
      id: "graph-subject",
      mail: null,
      userPrincipalName: "phone-identifier",
    });
    fetch.mockResolvedValueOnce(
      Response.json({
        sub: "pairwise-oidc-subject",
        email: "mailbox@outlook.com",
      }),
    );
    service.saveMailAccount.mockResolvedValueOnce("existing-account");
    await expect(start()()).resolves.toBe("existing-account");
    expect(fetch).toHaveBeenNthCalledWith(
      3,
      "https://graph.microsoft.com/oidc/userinfo",
      expect.objectContaining({
        headers: { authorization: "Bearer test-access" },
      }),
    );
    expect(service.saveMailAccount).toHaveBeenCalledWith(
      "owner",
      "outlook",
      "mailbox@outlook.com",
      expect.objectContaining({ subject: "graph-subject" }),
      "existing-account",
      undefined,
    );
    expect(warn).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { email: "phone-identifier" },
    { email: "other@outlook.com", sub: null },
  ])(
    "rejects unusable UserInfo responses without saving or logging",
    async (userInfo) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const fetch = graph({
        id: "graph-subject",
        mail: null,
        userPrincipalName: "phone-identifier",
      });
      fetch.mockResolvedValueOnce(Response.json(userInfo));
      await expect(start()()).rejects.toMatchObject({
        outcome: "identity_failed",
      });
      expect(service.saveMailAccount).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
    },
  );
  it("keeps a verified Graph identity required before the fallback", async () => {
    const fetch = graph({ mail: null, userPrincipalName: "phone-identifier" });
    await expect(start()()).rejects.toMatchObject({
      outcome: "identity_failed",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(service.saveMailAccount).not.toHaveBeenCalled();
  });
  it.each(["HTTP rejection", "network failure", "malformed JSON"])(
    "fails safely on UserInfo %s",
    async (failure) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const fetch = graph({
        id: "graph-subject",
        mail: null,
        userPrincipalName: "phone-identifier",
      });
      if (failure === "HTTP rejection")
        fetch.mockResolvedValueOnce(
          Response.json({ error: "PRIVATE" }, { status: 403 }),
        );
      else if (failure === "network failure")
        fetch.mockRejectedValueOnce(new Error("PRIVATE"));
      else
        fetch.mockResolvedValueOnce(new Response("PRIVATE", { status: 200 }));
      await expect(start()()).rejects.toMatchObject({
        outcome: "identity_failed",
      });
      expect(service.saveMailAccount).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
    },
  );
  it.each([
    [403, { error: "PRIVATE-RESPONSE" }],
    [200, { sub: "PRIVATE-SUB" }],
    [
      200,
      { sub: "PRIVATE-SUB", email: "PRIVATE-PHONE" },
    ],
  ] as const)(
    "never logs Microsoft identity failure responses (%s)",
    async (status, body) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      graph({
        id: "graph-subject",
        mail: null,
        userPrincipalName: "phone-identifier",
      }).mockResolvedValueOnce(Response.json(body, { status }));
      await expect(start()()).rejects.toMatchObject({
        outcome: status === 200 ? "address_required" : "identity_failed",
      });
      expect(warn).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
    },
  );
});
