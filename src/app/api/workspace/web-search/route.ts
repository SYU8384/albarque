import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { readWebSearchStatus, removeWebSearchKey, saveWebSearchKey, WebSearchError } from "@/lib/server/local-web-search";

/**
 * Web search settings, desktop app only (Phase 4f-iii): which search the app
 * uses, and an optional Brave Search or Tavily key.
 */
const STATUS: Record<WebSearchError["code"], number> = {
  not_desktop: 404, invalid_key: 400,
  authentication_failed: 422, invalid_output: 422, search_unavailable: 422,
  rate_limited: 503, unreachable: 503,
};
const noStore = { "Cache-Control": "private, no-store" };
const options = {
  mappers: [(error: unknown) => error instanceof WebSearchError
    ? NextResponse.json({ error: error.code }, { status: STATUS[error.code], headers: noStore })
    : undefined],
  fallback: { status: 500, message: "web_search_settings_unavailable" },
};

export const GET = withRouteAuth(async () => NextResponse.json(await readWebSearchStatus(), { headers: noStore }), options);

export const PUT = withRouteAuth(async (_user, request) => {
  const body = await request.json().catch(() => null) as { provider?: unknown; apiKey?: unknown } | null;
  return NextResponse.json(await saveWebSearchKey({ provider: body?.provider, apiKey: body?.apiKey }), { headers: noStore });
}, options);

export const DELETE = withRouteAuth(async () => NextResponse.json(await removeWebSearchKey(), { headers: noStore }), options);
