import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildGmailOAuthAuthorizeUrl,
  createGmailOAuthState,
  createGoogleOAuthState,
  exchangeGmailOAuthCode,
  fetchGmailProfileEmail,
  GMAIL_OAUTH_SCOPE,
  GmailOAuthExchangeError,
  GmailOAuthReauthRequiredError,
  GmailOAuthStateError,
  gmailOAuthRedirectUri,
  refreshGmailAccessToken,
  verifyGmailOAuthState
} from "./gmail-oauth";

const env = {
  ALBARQUE_ENCRYPTION_KEY: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret"
};

describe("gmail oauth state", () => {
  it("round trips a signed state payload", () => {
    const state = createGmailOAuthState("user-1", env);
    const payload = verifyGmailOAuthState(state, env);

    expect(payload.userId).toBe("user-1");
    expect(payload.purpose).toBe("email");
    expect(payload.nonce).toBeTruthy();
  });

  it("binds a calendar state to its connector purpose", () => {
    const state = createGoogleOAuthState("user-1", "calendar", env);

    expect(verifyGmailOAuthState(state, env)).toMatchObject({
      userId: "user-1",
      purpose: "calendar"
    });
  });

  it("rejects a tampered state", () => {
    const state = createGmailOAuthState("user-1", env);
    const [version, encoded] = state.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ userId: "attacker", nonce: "n", issuedAt: Date.now() })
    ).toString("base64url");
    const tamperedSignature = `${version}.${encoded}.${state.split(".")[2].slice(0, -2)}aa`;
    const forged = `${version}.${forgedPayload}.${state.split(".")[2]}`;

    expect(() => verifyGmailOAuthState(tamperedSignature, env)).toThrow(GmailOAuthStateError);
    expect(() => verifyGmailOAuthState(forged, env)).toThrow(GmailOAuthStateError);
  });

  it("rejects an expired state", () => {
    const now = Date.now();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now - 11 * 60 * 1000);
      const state = createGmailOAuthState("user-1", env);
      vi.setSystemTime(now);

      expect(() => verifyGmailOAuthState(state, env)).toThrow(GmailOAuthStateError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects malformed state strings", () => {
    expect(() => verifyGmailOAuthState("not-a-state", env)).toThrow(GmailOAuthStateError);
    expect(() => verifyGmailOAuthState("", env)).toThrow(GmailOAuthStateError);
  });
});

describe("gmail oauth urls", () => {
  it("builds an authorize url with offline send-only access", () => {
    const url = new URL(
      buildGmailOAuthAuthorizeUrl({
        clientId: "client-id",
        redirectUri: "https://app.example.com/api/email/connectors/gmail/oauth/callback",
        state: "state-value"
      }, env)
    );

    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/email/connectors/gmail/oauth/callback");
    expect(url.searchParams.get("scope")).toBe(GMAIL_OAUTH_SCOPE);
    expect(url.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/gmail.send");
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("scope")).toContain("email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("state-value");
  });

  it("builds the redirect uri from the request origin", () => {
    expect(gmailOAuthRedirectUri("http://localhost:3000")).toBe(
      "http://localhost:3000/api/email/connectors/gmail/oauth/callback"
    );
    expect(gmailOAuthRedirectUri("https://open-manager-preview-tasks.vercel.app")).toBe(
      "https://open-manager-preview-tasks.vercel.app/api/email/connectors/gmail/oauth/callback"
    );
  });

  it("canonicalizes every production alias to the configured app origin", () => {
    for (const origin of [
      "https://albarque.com",
      "https://www.albarque.com/",
      "https://app.albarque.com"
    ]) {
      expect(gmailOAuthRedirectUri(origin)).toBe(
        "https://app.albarque.com/api/email/connectors/gmail/oauth/callback"
      );
    }
  });
});

describe("gmail oauth token exchange", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exchanges an authorization code for tokens", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
          scope: GMAIL_OAUTH_SCOPE
        }),
        { status: 200 }
      )
    );

    const tokens = await exchangeGmailOAuthCode(
      { code: "code-1", state: "state-value", redirectUri: "http://localhost:3000/api/email/connectors/gmail/oauth/callback" },
      env
    );

    expect(tokens).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresInSeconds: 3600,
      scope: GMAIL_OAUTH_SCOPE
    });

    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = init?.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-1");
    const { createHash } = await import("node:crypto");
    const { googleCodeChallenge } = await import("./gmail-oauth");
    const verifier = body.get("code_verifier")!;
    expect(verifier).toHaveLength(43);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(googleCodeChallenge("state-value", env));
    expect(googleCodeChallenge("different-state", env)).not.toBe(googleCodeChallenge("state-value", env));
    expect(body.get("client_id")).toBe("client-id");
  });

  it("fails when Google does not return a refresh token", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200 })
    );

    await expect(
      exchangeGmailOAuthCode({ code: "code-1", state: "state-value", redirectUri: "http://localhost:3000/callback" }, env)
    ).rejects.toThrow(GmailOAuthExchangeError);
  });

  it("surfaces Google error descriptions on exchange failure", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "redirect_uri_mismatch", error_description: "Bad redirect" }), { status: 400 })
    );

    await expect(
      exchangeGmailOAuthCode({ code: "code-1", state: "state-value", redirectUri: "http://localhost:3000/callback" }, env)
    ).rejects.toThrow(/redirect_uri_mismatch/);
  });

  it("refreshes an access token", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ access_token: "access-2", expires_in: 1800 }), { status: 200 })
    );

    const refreshed = await refreshGmailAccessToken("refresh-1", env);

    expect(refreshed).toEqual({ accessToken: "access-2", expiresInSeconds: 1800 });
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect((init?.body as URLSearchParams).get("refresh_token")).toBe("refresh-1");
  });

  it("maps invalid_grant to a reauth-required error", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token has been revoked." }), { status: 400 })
    );

    await expect(refreshGmailAccessToken("refresh-1", env)).rejects.toThrow(GmailOAuthReauthRequiredError);
  });

  it("reads the google account email from the userinfo endpoint", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ email: "creator@gmail.com" }), { status: 200 })
    );

    await expect(fetchGmailProfileEmail("access-1")).resolves.toBe("creator@gmail.com");
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("https://www.googleapis.com/oauth2/v2/userinfo");
  });
});
