import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  checkFixedWindowRateLimit,
  enforceFixedWindowRateLimit,
  hashRateLimitKey,
  ipFromHeaders,
  RateLimitExceededError
} from "./rate-limit";

describe("fixed-window rate limiting", () => {
  it("extracts the first forwarded IP address", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      "x-real-ip": "198.51.100.5"
    });

    expect(ipFromHeaders(headers)).toBe("203.0.113.9");
  });

  it("uses hashed keys when calling the database limiter RPC", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
      error: null
    }));
    const supabase = { rpc } as unknown as SupabaseClient;

    await expect(
      checkFixedWindowRateLimit({
        scope: "auth.invite_redeem.ip",
        key: "203.0.113.9",
        limit: 5,
        windowSeconds: 60,
        now: new Date("2026-06-21T00:00:00.000Z"),
        supabase
      })
    ).resolves.toEqual({
      allowed: true,
      remaining: 4,
      retryAfterSeconds: 0
    });

    expect(rpc).toHaveBeenCalledWith("om_check_rate_limit", {
      p_scope: "auth.invite_redeem.ip",
      p_key_hash: hashRateLimitKey("203.0.113.9"),
      p_limit: 5,
      p_window_seconds: 60,
      p_now: "2026-06-21T00:00:00.000Z"
    });
  });

  it("throws a typed error when the limiter rejects a request", async () => {
    const supabase = {
      rpc: vi.fn(async () => ({
        data: [{ allowed: false, remaining: 0, retry_after_seconds: 42 }],
        error: null
      }))
    } as unknown as SupabaseClient;

    await expect(
      enforceFixedWindowRateLimit({
        scope: "auth.request_access.ip",
        key: "203.0.113.10",
        limit: 5,
        windowSeconds: 60,
        supabase
      })
    ).rejects.toMatchObject({
      name: "RateLimitExceededError",
      retryAfterSeconds: 42
    } satisfies Partial<RateLimitExceededError>);
  });
});
