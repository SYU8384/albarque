import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_CALENDAR_COLOR_RULES } from "@/lib/calendar-color-scheme";
import { calendarSchemeFromLegacy, calendarSchemePreset, reviewCalendarScheme } from "@/lib/calendar-scheme";
const auth = vi.hoisted(() => vi.fn());
const factory = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: auth, authApiErrorResponse: (error: Error) => error.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: factory }));
import { GET, POST } from "./route";
const version = "11111111-1111-1111-1111-111111111111";
const legacyVersion = "22222222-2222-2222-2222-222222222222";
const req = (body: unknown) => new NextRequest("http://localhost/api/calendar/color-scheme/v2", { method: "POST", body: JSON.stringify(body) });
const body = () => ({ action: "review", scheme: calendarSchemePreset("simple"), expectedVersion: null, expectedLegacyVersion: null });
describe("v2 calendar scheme API", () => {
  let saved: any, legacy: any;
  const scopes: Array<[string, string, string]> = [], rpc = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks(); scopes.length = 0; saved = null; legacy = null;
    auth.mockResolvedValue({ id: "owner" });
    factory.mockReturnValue({
      from: (table: string) => {
        const query = {
          select: () => query,
          eq: (key: string, value: string) => { scopes.push([table, key, value]); return query; },
          maybeSingle: async () => ({ data: table === "workspace_calendar_schemes_v2" ? saved : legacy, error: null })
        }; return query;
      }, rpc
    });
    rpc.mockImplementation(async (_name, args) => ({ data: [{ scheme_json: args.p_scheme, version }], error: null }));
  });
  it("offers Simple defaults without persisting during reads", async () => {
    const response = await GET(new NextRequest("http://localhost")); const value = await response.json();
    expect(value).toMatchObject({ source: "default", version: null, legacyVersion: null });
    expect(value.scheme.categories).toHaveLength(7); expect(response.headers.get("cache-control")).toContain("no-store"); expect(rpc).not.toHaveBeenCalled();
    expect(scopes.every((entry) => entry[2] === "owner")).toBe(true);
  });
  it("converts existing v1 settings without rewriting or dropping urgency", async () => {
    legacy = { rules_json: DEFAULT_CALENDAR_COLOR_RULES, version: legacyVersion };
    const response = await GET(new NextRequest("http://localhost")); const value = await response.json();
    expect(value).toMatchObject({ source: "legacy", legacyVersion, version: null });
    expect(value.scheme.urgency.colorOverride).toBe(true); expect(value.scheme.urgency.name).toBe(DEFAULT_CALENDAR_COLOR_RULES[7].name);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("prefers the saved v2 scheme", async () => {
    saved = { scheme_json: calendarSchemePreset("detailed"), version };
    const value = await (await GET(new NextRequest("http://localhost"))).json();
    expect(value.source).toBe("saved"); expect(value.version).toBe(version); expect(scopes).toHaveLength(1);
  });
  it("reviews all rules and bounds the month preview, with no persistence", async () => {
    const input = body(); input.scheme.categories[1].keywords.push("coffee");
    const response = await POST(req({ ...input, events: Array.from({ length: 201 }, (_, i) => ({ id: String(i), title: "Coffee" })), totalEvents: 300 }));
    const value = await response.json();
    expect(value.adjustments.length).toBeGreaterThan(0); expect(value.events).toHaveLength(200); expect(value.totalEvents).toBe(300); expect(value.truncated).toBe(true); expect(rpc).not.toHaveBeenCalled();
  });
  it("requires final explicit confirmation and rejects a silently adjusted schema", async () => {
    expect((await POST(req({ ...body(), action: "confirm" }))).status).toBe(400);
    const input = body(); input.scheme.categories[1].keywords.push("coffee");
    expect((await POST(req({ ...input, action: "confirm", confirmed: true }))).status).toBe(409);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("saves the exact reviewed final scheme through the authenticated-owner RPC", async () => {
    const draft = body().scheme; draft.categories[1].keywords.push("coffee");
    const final = reviewCalendarScheme(draft, calendarSchemePreset("simple")).scheme;
    const response = await POST(req({ ...body(), scheme: final, action: "confirm", confirmed: true, userId: "someone-else" }));
    expect(response.status).toBe(200); expect(rpc).toHaveBeenCalledWith("om_confirm_calendar_scheme_v2", expect.objectContaining({ p_user_id: "owner", p_scheme: final, p_expected_version: null }));
  });
  it("retains intentional shared keywords on confirmation", async () => {
    const draft = body().scheme; draft.categories[1].keywords.push("coffee");
    const resolutions = { coffee: "shared" }, final = reviewCalendarScheme(draft, calendarSchemePreset("simple"), [], resolutions).scheme;
    expect((await POST(req({ ...body(), scheme: final, action: "confirm", confirmed: true, resolutions }))).status).toBe(200);
    expect(final.sharedKeywords).toEqual(["coffee"]);
  });
  it("rejects stale v2 and legacy activation versions before writes", async () => {
    saved = { scheme_json: calendarSchemePreset("simple"), version };
    expect((await POST(req(body()))).status).toBe(409); expect(rpc).not.toHaveBeenCalled();
    saved = null; legacy = { rules_json: DEFAULT_CALENDAR_COLOR_RULES, version: legacyVersion };
    const input = { ...body(), scheme: calendarSchemeFromLegacy(DEFAULT_CALENDAR_COLOR_RULES) };
    expect((await POST(req(input))).status).toBe(409);
  });
  it("maps a transactional first-save race to 409", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "calendar_scheme_conflict" } });
    expect((await POST(req({ ...body(), action: "confirm", confirmed: true }))).status).toBe(409);
  });
  it("rejects anonymous access before any persistence or reads", async () => {
    auth.mockRejectedValue(new Error("Unauthorized"));
    expect((await GET(new NextRequest("http://localhost"))).status).toBe(401);
    expect((await POST(req(body()))).status).toBe(401); expect(factory).not.toHaveBeenCalled();
  });
  it("rejects malformed settings, preview colors and oversized bodies", async () => {
    const input = body(); input.scheme.categories[0].parentId = "missing";
    expect((await POST(req(input))).status).toBe(400);
    expect((await POST(req({ ...body(), events: [{ id: "1", title: "event", sourceColor: "url(evil)" }] }))).status).toBe(400);
    expect((await POST(new NextRequest("http://localhost", { method: "POST", body: "a".repeat(262145) }))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
});
