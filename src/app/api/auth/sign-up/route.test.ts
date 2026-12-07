import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { PUBLIC_INVITE_REDEMPTION_ERROR } from "@/lib/server/alpha-invitations";
import { POST } from "./route";

describe("/api/auth/sign-up invite redemption", () => {
  const previousAllowlist = process.env.ALBARQUE_ALLOWED_EMAILS;

  afterEach(() => {
    if (previousAllowlist === undefined) {
      delete process.env.ALBARQUE_ALLOWED_EMAILS;
    } else {
      process.env.ALBARQUE_ALLOWED_EMAILS = previousAllowlist;
    }
  });

  it("does not retain allowlist-only password signup as a fallback", async () => {
    process.env.ALBARQUE_ALLOWED_EMAILS = "allowed@example.com";

    const response = await POST(
      new NextRequest("http://localhost/api/auth/sign-up", {
        method: "POST",
        body: JSON.stringify({
          email: "allowed@example.com",
          password: "password123"
        })
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: PUBLIC_INVITE_REDEMPTION_ERROR
    });
  });
});
