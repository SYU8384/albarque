import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authState = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!authState.user) {
      throw new Error("Authentication required.");
    }
    return authState.user;
  }
}));

describe("GET /api/email/connectors/gmail/oauth/authorize", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1" };
    process.env.ALBARQUE_ENCRYPTION_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
    process.env.GOOGLE_CLIENT_ID = "client-id";
    process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  });

  it("redirects to Google with a signed state cookie", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost:3000/api/email/connectors/gmail/oauth/authorize"));

    expect(response.status).toBe(307);
    const location = response.headers.get("location");
    expect(location).toBeTruthy();
    const url = new URL(location!);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/email/connectors/gmail/oauth/callback");
    expect(url.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/gmail.send");
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("scope")).toContain("email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(response.headers.get("set-cookie")).toContain("om_gmail_oauth_state=");
  });

  it("redirects to settings with an auth error when unauthenticated", async () => {
    authState.user = null;
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost:3000/api/email/connectors/gmail/oauth/authorize"));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=auth");
  });

  it("redirects to settings with a config error when Google credentials are missing", async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost:3000/api/email/connectors/gmail/oauth/authorize"));

    expect(response.headers.get("location")).toBe("http://localhost:3000/settings/email?gmail_oauth=error&reason=config");
  });
});
