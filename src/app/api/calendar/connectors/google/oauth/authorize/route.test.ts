import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GOOGLE_CALENDAR_AND_TASKS_SCOPE } from "@/lib/server/calendar-connector";

const authState = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!authState.user) {
      throw new Error("Authentication required.");
    }
    return authState.user;
  },
}));

describe("GET /api/calendar/connectors/google/oauth/authorize", () => {
  beforeEach(() => {
    vi.resetModules();
    authState.user = { id: "u1" };
    process.env.ALBARQUE_ENCRYPTION_KEY = Buffer.from(
      "0123456789abcdef0123456789abcdef",
    ).toString("base64");
    process.env.GOOGLE_CLIENT_ID = "client-id";
    process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  });

  it("uses the registered Gmail callback with calendar-only scope and state", async () => {
    const { GET } = await import("./route");
    const response = await GET(
      new NextRequest(
        "http://localhost:3000/api/calendar/connectors/google/oauth/authorize",
      ),
    );

    const url = new URL(response.headers.get("location")!);
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/email/connectors/gmail/oauth/callback",
    );
    expect(url.searchParams.get("scope")).toBe(
      "openid email " + GOOGLE_CALENDAR_AND_TASKS_SCOPE,
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get("scope")).not.toContain("gmail.");
    expect(response.headers.get("set-cookie")).toContain(
      "om_calendar_oauth_state=",
    );

    const { verifyGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    expect(verifyGmailOAuthState(url.searchParams.get("state")!)).toMatchObject(
      {
        userId: "u1",
        purpose: "calendar",
      },
    );
  });
});
