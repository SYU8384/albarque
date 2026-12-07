import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  intlMiddleware: vi.fn(() => new Response(null, { headers: { "x-intl-middleware": "1" } }))
}));

vi.mock("next-intl/middleware", () => ({
  default: () => mocks.intlMiddleware
}));

vi.mock("next/server", () => ({
  NextResponse: {
    redirect: (url: URL, status = 307) => new Response(null, { status, headers: { location: url.toString() } }),
    next: () => new Response(null, { headers: { "x-next": "1" } }),
    json: (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init)
  }
}));

const {
  default: middleware,
  buildAlphaInviteRedirectUrl,
  buildMaintenanceResponse,
  config
} = await import("./middleware");

describe("middleware matcher", () => {
  const matches = (path: string) => new RegExp(`^${config.matcher}$`).test(path);

  it("leaves API routes out, so an API call is one invocation", () => {
    for (const path of ["/api", "/api/", "/api/email/messages", "/api/cron/email-triage", "/api/manager/updates"]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it("keeps pages and locale routes in, including names that merely start with api", () => {
    for (const path of ["/", "/en", "/ja/inbox", "/zh-CN/manager", "/inbox", "/apiary", "/api-docs", "/marketplace"]) {
      expect(matches(path), path).toBe(true);
    }
  });

  it("keeps static assets out", () => {
    for (const path of ["/_next/static/chunk.js", "/_vercel/insights/script.js", "/favicon.ico", "/robots.txt"]) {
      expect(matches(path), path).toBe(false);
    }
  });
});

function makeRequest(url: string, method = "GET") {
  return {
    nextUrl: new URL(url),
    method
  };
}

describe("retired Marketplace routes", () => {
  it.each([
    ["GET", "/marketplace"],
    ["GET", "/ja/marketplace"],
    ["GET", "/zh-CN/admin/marketplace/"],
    ["GET", "/api/marketplace/discovery"],
    ["PATCH", "/api/admin/marketplace/reports/old-id"]
  ])("returns 404 for %s %s before host and locale routing", (method, path) => {
    mocks.intlMiddleware.mockClear();
    const response = middleware(makeRequest(`https://albarque.com${path}`, method) as never);

    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.intlMiddleware).not.toHaveBeenCalled();
  });

  it("keeps other admin URLs and similarly named paths on their normal routes", () => {
    const origin = "https://app.albarque.com";
    expect(middleware(makeRequest(origin + "/admin/users") as never).headers.get("x-intl-middleware")).toBe("1");
    expect(middleware(makeRequest(origin + "/marketplace-guide") as never).headers.get("x-intl-middleware")).toBe("1");
    expect(middleware(makeRequest(origin + "/api/admin/users") as never).headers.get("x-next")).toBe("1");
  });
});

describe("middleware alpha invite redirects", () => {
  it("routes locale-root alpha invite URLs to the authenticated app shell", () => {
    const redirectUrl = buildAlphaInviteRedirectUrl(
      new URL("https://app.albarque.test/en?invite=invite_token&email=Invited%2BTest%40Example.com")
    );

    expect(redirectUrl?.toString()).toBe(
      "https://app.albarque.test/today?invite=invite_token&email=Invited%2BTest%40Example.com"
    );
  });

  it("leaves non-invite locale-root URLs to normal locale middleware handling", () => {
    expect(buildAlphaInviteRedirectUrl(new URL("https://app.albarque.test/en"))).toBeUndefined();
  });

  it("redirects alpha invite requests before locale middleware runs", () => {
    mocks.intlMiddleware.mockClear();

    const response = middleware(makeRequest("https://app.albarque.test/en?invite=invite_token") as never);

    expect(response.headers.get("location")).toBe("https://app.albarque.test/today?invite=invite_token");
    expect(mocks.intlMiddleware).not.toHaveBeenCalled();
  });

  it("delegates prefixless app routes to next-intl instead of rewriting to /en", () => {
    mocks.intlMiddleware.mockClear();
    const request = makeRequest("https://app.albarque.test/today?invite=invite_token");

    const response = middleware(request as never);

    expect(response.headers.get("x-intl-middleware")).toBe("1");
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(mocks.intlMiddleware).toHaveBeenCalledWith(request);
  });

  it("delegates locale-prefixed app routes to next-intl for locale resolution", () => {
    mocks.intlMiddleware.mockClear();
    const request = makeRequest("https://app.albarque.test/zh-CN/manager");

    const response = middleware(request as never);

    expect(response.headers.get("x-intl-middleware")).toBe("1");
    expect(mocks.intlMiddleware).toHaveBeenCalledWith(request);
  });

  it("blocks every non-read request while maintenance mode is enabled", async () => {
    const previous = process.env.ALBARQUE_MAINTENANCE_MODE;
    process.env.ALBARQUE_MAINTENANCE_MODE = "true";
    mocks.intlMiddleware.mockClear();

    const response = middleware(makeRequest("https://app.albarque.test/api/email/messages", "POST") as never);

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("900");
    await expect(response.json()).resolves.toEqual({
      error: "Scheduled maintenance is in progress. Please retry shortly."
    });
    expect(mocks.intlMiddleware).not.toHaveBeenCalled();

    process.env.ALBARQUE_MAINTENANCE_MODE = previous;
  });

  it("keeps read-only requests available during maintenance", () => {
    const previous = process.env.ALBARQUE_MAINTENANCE_MODE;
    process.env.ALBARQUE_MAINTENANCE_MODE = "true";

    expect(buildMaintenanceResponse(makeRequest("https://app.albarque.test/api/health") as never)).toBeUndefined();

    process.env.ALBARQUE_MAINTENANCE_MODE = previous;
  });

  it("permanently redirects the apex host and legacy workspace paths before locale handling", () => {
    mocks.intlMiddleware.mockClear();

    const rootResponse = middleware(makeRequest("https://albarque.com/") as never);
    const inboxResponse = middleware(makeRequest("https://albarque.com/inbox?message=abc") as never);

    expect(rootResponse.status).toBe(308);
    expect(rootResponse.headers.get("location")).toBe("https://www.albarque.com/");
    expect(inboxResponse.status).toBe(308);
    expect(inboxResponse.headers.get("location")).toBe("https://app.albarque.com/inbox?message=abc");
    expect(mocks.intlMiddleware).not.toHaveBeenCalled();
  });

  it("keeps API callbacks on their original host", () => {
    const response = middleware(
      makeRequest("https://albarque.com/api/email/connectors/gmail/oauth/callback?code=code&state=state") as never
    );

    expect(response.headers.get("x-next")).toBe("1");
  });
});

describe("Inbox document preload", () => {
  it.each([
    ["/inbox", "document", true, true],
    ["/inbox?workflow=waiting", "document", true, false],
    ["/inbox", "empty", true, false],
    ["/inbox", "document", false, false],
  ])("only preloads the signed-in bare Inbox document (%s, %s, %s)", (path, destination, signedIn, expected) => {
    const response = middleware({
      ...makeRequest("https://app.albarque.test" + path),
      headers: new Headers({ "sec-fetch-dest": destination }),
      cookies: { getAll: () => signedIn ? [{ name: "sb-example-auth-token.0" }] : [] }
    } as never);
    expect(response.headers.get("link")?.includes("firstPage=true") ?? false).toBe(expected);
  });
});
