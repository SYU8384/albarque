import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.name === "AuthRequiredError") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

import { parseCronLimit, requireCronSecret, statusErrorMapper, withRouteAuth } from "./route-envelope";

function authError() {
  const error = new Error("Authentication required.");
  error.name = "AuthRequiredError";
  return error;
}


const user = { id: "user-1" };
const request = () => new NextRequest("http://localhost/api/test");

describe("withRouteAuth", () => {
  beforeEach(() => {
    mocks.requireAuthenticatedUser.mockReset().mockResolvedValue(user);
  });

  it("passes the authenticated user and request to the handler", async () => {
    const handler = vi.fn(async (principal: { id: string }, req: NextRequest) =>
      Response.json({ userId: principal.id, url: req.nextUrl.pathname }));
    const route = withRouteAuth(handler);

    const response = await route(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ userId: "user-1", url: "/api/test" });
    expect(mocks.requireAuthenticatedUser).toHaveBeenCalledWith(undefined, { localCheck: true });
  });

  it("tags JSON reads and answers an unchanged read with 304", async () => {
    const route = withRouteAuth(async () => Response.json({ rows: [1, 2] }));
    const first = await route(request());
    const tag = first.headers.get("etag");
    expect(tag).toBeTruthy();
    const again = await route(new NextRequest("http://localhost/api/test", { headers: { "If-None-Match": tag! } }));
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("does not tag writes", async () => {
    const route = withRouteAuth(async () => Response.json({ ok: true }));
    const response = await route(new NextRequest("http://localhost/api/test", { method: "POST" }));
    expect(response.headers.get("etag")).toBeNull();
  });

  it("passes the request to requireAuthenticatedUser when bearer is enabled", async () => {
    const route = withRouteAuth(async () => Response.json({ ok: true }), { bearer: true });
    const req = request();
    await route(req);
    expect(mocks.requireAuthenticatedUser).toHaveBeenCalledWith(req, { localCheck: true });
  });

  it("maps auth errors with status and body", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(authError());
    const route = withRouteAuth(async () => Response.json({ ok: true }));

    const response = await route(request());
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Authentication required." });
  });

  it("runs domain mappers after the auth mapper, in order", async () => {
    const first = vi.fn(() => undefined);
    const second = vi.fn(() => ({ status: 409, body: { error: "conflict" } }));
    const route = withRouteAuth(async () => {
      throw new Error("boom");
    }, { mappers: [first, second] });

    const response = await route(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "conflict" });
    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
  });

  it("lets the auth mapper win over domain mappers", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(authError());
    const domain = vi.fn(() => ({ status: 500, body: { error: "wrapped" } }));
    const route = withRouteAuth(async () => Response.json({ ok: true }), { mappers: [domain] });

    const response = await route(request());
    expect(response.status).toBe(401);
    expect(domain).not.toHaveBeenCalled();
  });

  it("passes Response-returning mappers through untouched", async () => {
    const custom = Response.json({ error: "custom response" }, { status: 418, headers: { "x-test": "yes" } });
    const route = withRouteAuth(async () => {
      throw new Error("boom");
    }, { mappers: [() => custom] });

    const response = await route(request());
    expect(response.status).toBe(418);
    expect(response.headers.get("x-test")).toBe("yes");
    await expect(response.json()).resolves.toEqual({ error: "custom response" });
  });

  it("normalizes numeric mapper results into { error } bodies", async () => {
    const route = withRouteAuth(async () => {
      throw new Error("teapot");
    }, { mappers: [() => 418] });

    const response = await route(request());
    expect(response.status).toBe(418);
    await expect(response.json()).resolves.toEqual({ error: "teapot" });
  });

  it("falls back to a 500 JSON error when nothing maps", async () => {
    const route = withRouteAuth(async () => {
      throw new Error("kaboom");
    });

    const response = await route(request());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "kaboom" });
  });

  it("stringifies non-Error throws in the default fallback", async () => {
    const route = withRouteAuth(async () => {
      throw "plain string";
    });

    const response = await route(request());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "plain string" });
  });

  it("honors a custom fallback status and message", async () => {
    const route = withRouteAuth(async () => {
      throw new Error("kaboom");
    }, { fallback: { status: 400, message: "Fixed message." } });

    const response = await route(request());
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Fixed message." });
  });

  it("supports function fallbacks for logging and custom bodies", async () => {
    const seen: string[] = [];
    const route = withRouteAuth(async () => {
      throw new Error("kaboom");
    }, {
      fallback: (error) => {
        seen.push(error instanceof Error ? error.message : "unknown");
        return Response.json({ error: "Masked." }, { status: 503 });
      }
    });

    const response = await route(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "Masked." });
    expect(seen).toEqual(["kaboom"]);
  });

  it("requires a request argument (Next route type validation)", async () => {
    // Next.js rejects exported handlers whose first parameter is optional;
    // the wrapper therefore always receives the request from Next.
    const route = withRouteAuth(async (principal: { id: string }) => Response.json({ userId: principal.id }));
    const response = await route(new NextRequest("http://localhost/api/x"));
    expect(response.status).toBe(200);
  });
});

describe("statusErrorMapper", () => {
  it("returns undefined without a fallback when the status is undefined", () => {
    const mapper = statusErrorMapper(() => undefined);
    expect(mapper(new Error("x"))).toBeUndefined();
  });

  it("maps to a status body pair with the default message", () => {
    const mapper = statusErrorMapper((error) => (error instanceof RangeError ? 422 : undefined));
    expect(mapper(new RangeError("bad range"))).toEqual({ status: 422, body: { error: "bad range" } });
  });

  it("always maps when fallbackStatus is set", () => {
    const mapper = statusErrorMapper(() => undefined, { fallbackStatus: 500 });
    expect(mapper(new Error("x"))).toEqual({ status: 500, body: { error: "x" } });
  });

  it("supports custom messages", () => {
    const mapper = statusErrorMapper(() => undefined, {
      fallbackStatus: 500,
      message: (error) => (error instanceof Error ? error.message : "Could not load.")
    });
    expect(mapper("nope")).toEqual({ status: 500, body: { error: "Could not load." } });
  });
});

describe("requireCronSecret", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.ALBARQUE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    delete process.env.ALBARQUE_INTERNAL_JOB_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  const cronRequest = (headers: Record<string, string> = {}) =>
    new NextRequest("http://localhost/api/cron/test", { headers });

  it("accepts a matching bearer secret", () => {
    process.env.ALBARQUE_CRON_SECRET = "secret";
    expect(requireCronSecret(cronRequest({ authorization: "Bearer secret" }))).toBeUndefined();
  });

  it("accepts the secondary CRON_SECRET", () => {
    process.env.CRON_SECRET = "vercel";
    expect(requireCronSecret(cronRequest({ authorization: "Bearer vercel" }))).toBeUndefined();
  });

  it("trims configured secrets before comparing", () => {
    process.env.ALBARQUE_CRON_SECRET = "  secret  ";
    expect(requireCronSecret(cronRequest({ authorization: "Bearer secret" }))).toBeUndefined();
  });

  it("rejects with 401 when a secret is configured but missing or wrong", async () => {
    process.env.ALBARQUE_CRON_SECRET = "secret";
    const response = requireCronSecret(cronRequest());
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toEqual({ error: "Unauthorized." });
  });

  it("passes through in non-production when nothing is configured", () => {
    expect(requireCronSecret(cronRequest())).toBeUndefined();
  });

  it("returns 500 in production when nothing is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const response = requireCronSecret(cronRequest());
    expect(response?.status).toBe(500);
    await expect(response?.json()).resolves.toEqual({
      error: "ALBARQUE_CRON_SECRET or CRON_SECRET is required in production."
    });
    vi.unstubAllEnvs();
  });

  it("supports a custom secret list and missing-secret message", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const response = requireCronSecret(cronRequest(), {
      secrets: [undefined],
      missingSecretMessage: "ALBARQUE_CRON_SECRET is required in production."
    });
    expect(response?.status).toBe(500);
    await expect(response?.json()).resolves.toEqual({ error: "ALBARQUE_CRON_SECRET is required in production." });
    vi.unstubAllEnvs();
  });

  it("accepts the internal job token when enabled", () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    expect(requireCronSecret(cronRequest({ "x-albarque-job-token": "internal" }), { allowInternalJobToken: true }))
      .toBeUndefined();
  });

  it("rejects a wrong internal job token even without cron secrets", () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    const response = requireCronSecret(cronRequest({ "x-albarque-job-token": "wrong" }), { allowInternalJobToken: true });
    expect(response?.status).toBe(401);
  });

  it("ignores the internal job token unless enabled", () => {
    process.env.ALBARQUE_INTERNAL_JOB_TOKEN = "internal";
    process.env.ALBARQUE_CRON_SECRET = "secret";
    expect(requireCronSecret(cronRequest({ "x-albarque-job-token": "internal" }))?.status).toBe(401);
  });
});

describe("parseCronLimit", () => {
  it("falls back for blank and non-numeric input", () => {
    expect(parseCronLimit(undefined, { fallback: 5, max: 20 })).toBe(5);
    expect(parseCronLimit(null, { fallback: 5, max: 20 })).toBe(5);
    expect(parseCronLimit("", { fallback: 5, max: 20 })).toBe(5);
    expect(parseCronLimit("abc", { fallback: 5, max: 20 })).toBe(5);
  });

  it("floors and clamps numeric input", () => {
    expect(parseCronLimit("3.9", { fallback: 5, max: 20 })).toBe(3);
    expect(parseCronLimit("0", { fallback: 5, max: 20 })).toBe(1);
    expect(parseCronLimit("99", { fallback: 5, max: 20 })).toBe(20);
    expect(parseCronLimit(7, { fallback: 5, max: 20 })).toBe(7);
  });

  it("honors a custom min", () => {
    expect(parseCronLimit("0", { fallback: 5, max: 20, min: 0 })).toBe(0);
  });
});
