import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authState = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null
}));

const upsertGmailOAuthConnectorMock = vi.hoisted(() => vi.fn());
const upsertGoogleCalendarConnectorMock = vi.hoisted(() => vi.fn());
const exchangeGmailOAuthCodeMock = vi.hoisted(() => vi.fn());
const fetchGmailProfileEmailMock = vi.hoisted(() => vi.fn());
const syncGmailInboundForUserMock = vi.hoisted(() => vi.fn());

const startGmailPushWatchMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!authState.user) {
      throw new Error("Authentication required.");
    }
    return authState.user;
  }
}));

vi.mock("@/lib/server/email-connectors", () => ({
  upsertGmailOAuthConnector: upsertGmailOAuthConnectorMock
}));

vi.mock("@/lib/server/calendar-connector", () => ({
  upsertGoogleCalendarConnector: upsertGoogleCalendarConnectorMock
}));

vi.mock("@/lib/server/gmail-inbound", () => ({
  syncGmailInboundForUser: syncGmailInboundForUserMock
}));

vi.mock("@/lib/server/gmail-push", () => ({
  startGmailPushWatch: startGmailPushWatchMock
}));

vi.mock("@/lib/server/gmail-oauth", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/server/gmail-oauth")>();
  return {
    ...original,
    exchangeGmailOAuthCode: exchangeGmailOAuthCodeMock,
    fetchGmailProfileEmail: fetchGmailProfileEmailMock
  };
});

const env = {
  ALBARQUE_ENCRYPTION_KEY: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")
};

function buildCallbackRequest(state: string, options: { cookieState?: string; cookieName?: string; code?: string | null } = {}) {
  const url = new URL("http://localhost:3000/api/email/connectors/gmail/oauth/callback");
  url.searchParams.set("state", state);
  if (options.code !== null) {
    url.searchParams.set("code", options.code ?? "code-1");
  }
  const headers = new Headers();
  if (options.cookieState) {
    headers.set("cookie", (options.cookieName ?? "om_gmail_oauth_state") + "=" + options.cookieState);
  }
  return new NextRequest(url, { headers });
}

describe("GET /api/email/connectors/gmail/oauth/callback", () => {
  beforeEach(async () => {
    vi.resetModules();
    authState.user = { id: "u1" };
    process.env.ALBARQUE_ENCRYPTION_KEY = env.ALBARQUE_ENCRYPTION_KEY;
    process.env.GOOGLE_CLIENT_ID = "client-id";
    process.env.GOOGLE_CLIENT_SECRET = "client-secret";
    upsertGmailOAuthConnectorMock.mockReset().mockResolvedValue({ connectors: [] });
    upsertGoogleCalendarConnectorMock.mockReset().mockResolvedValue(undefined);
    exchangeGmailOAuthCodeMock.mockReset().mockResolvedValue({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresInSeconds: 3600,
      scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly openid email"
    });
    fetchGmailProfileEmailMock.mockReset().mockResolvedValue("creator@gmail.com");
    syncGmailInboundForUserMock.mockReset().mockResolvedValue({ imported: 0 });
  });

  it("stores the connector and redirects to settings on success", async () => {
    const { createGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGmailOAuthState("u1");
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, { cookieState: state }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=connected");
    expect(exchangeGmailOAuthCodeMock).toHaveBeenCalledWith({
      state,
      code: "code-1",
      redirectUri: "http://localhost:3000/api/email/connectors/gmail/oauth/callback"
    });
    expect(upsertGmailOAuthConnectorMock).toHaveBeenCalledWith("u1", {
      fromEmail: "creator@gmail.com",
      refreshToken: "refresh-1",
      accessToken: "access-1",
      expiresInSeconds: 3600,
      scope: expect.stringContaining("gmail.readonly")
    });
  });

  it("stores calendar access through the shared callback without touching Gmail", async () => {
    const { createGoogleOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGoogleOAuthState("u1", "calendar");
    exchangeGmailOAuthCodeMock.mockResolvedValueOnce({
      accessToken: "calendar-access",
      refreshToken: "calendar-refresh",
      expiresInSeconds: 3600,
      scope: "openid email https://www.googleapis.com/auth/calendar.events"
    });
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, {
      cookieState: state,
      cookieName: "om_calendar_oauth_state"
    }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/connectors/calendar?calendar_oauth=connected");
    expect(upsertGoogleCalendarConnectorMock).toHaveBeenCalledWith("u1", {
      email: "creator@gmail.com",
      refreshToken: "calendar-refresh",
      accessToken: "calendar-access",
      expiresInSeconds: 3600,
      scope: "openid email https://www.googleapis.com/auth/calendar.events"
    });
    expect(upsertGmailOAuthConnectorMock).not.toHaveBeenCalled();
  });

  it("returns onboarding Calendar authorization to chat", async () => {
    const { createGoogleOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGoogleOAuthState("u1", "calendar", undefined, true);
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, {
      cookieState: state,
      cookieName: "om_calendar_oauth_state"
    }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/chat?calendar_oauth=connected");
    expect(upsertGoogleCalendarConnectorMock).toHaveBeenCalledWith("u1", expect.any(Object));
  });

  it("rejects a calendar state presented with the Gmail state cookie", async () => {
    const { createGoogleOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGoogleOAuthState("u1", "calendar");
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, {
      cookieState: state,
      cookieName: "om_gmail_oauth_state"
    }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/connectors/calendar?calendar_oauth=error&reason=state");
    expect(upsertGoogleCalendarConnectorMock).not.toHaveBeenCalled();
  });

  it("rejects a mismatched state cookie", async () => {
    const { createGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGmailOAuthState("u1");
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, { cookieState: createGmailOAuthState("u1") }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=state");
    expect(upsertGmailOAuthConnectorMock).not.toHaveBeenCalled();
  });

  it("rejects when the signed-in user differs from the state user", async () => {
    authState.user = { id: "someone-else" };
    const { createGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGmailOAuthState("u1");
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, { cookieState: state }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=user_mismatch");
    expect(upsertGmailOAuthConnectorMock).not.toHaveBeenCalled();
  });

  it("maps Google access_denied to a friendly error", async () => {
    const { GET } = await import("./route");
    const url = new URL("http://localhost:3000/api/email/connectors/gmail/oauth/callback");
    url.searchParams.set("error", "access_denied");

    const response = await GET(new NextRequest(url));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=denied");
  });

  it("redirects with an exchange error when the token exchange fails", async () => {
    exchangeGmailOAuthCodeMock.mockRejectedValue(new Error("invalid_grant: expired code"));
    const { createGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    const state = createGmailOAuthState("u1");
    const { GET } = await import("./route");

    const response = await GET(buildCallbackRequest(state, { cookieState: state }));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=exchange");
    expect(upsertGmailOAuthConnectorMock).not.toHaveBeenCalled();
  });
});
