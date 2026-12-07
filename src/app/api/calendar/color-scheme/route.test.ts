import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_CALENDAR_COLOR_RULES, reviewCalendarColorScheme } from "@/lib/calendar-color-scheme";
const auth = vi.hoisted(() => vi.fn());
const dbFactory = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: auth, authApiErrorResponse: (error: Error) => error.message === "Unauthorized" ? { status: 401, body: { error: "Unauthorized" } } : null }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: dbFactory }));
import { GET, POST } from "./route";
const rules = () => structuredClone(DEFAULT_CALENDAR_COLOR_RULES);
const request = (body: unknown) => new NextRequest("http://localhost/api/calendar/color-scheme", { method: "POST", body: JSON.stringify(body) });
describe("calendar scheme API", () => {
  const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), insert: vi.fn(), update: vi.fn() };
  beforeEach(() => {
    vi.clearAllMocks(); auth.mockResolvedValue({ id: "owner" });
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.update.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({ data: null, error: null }); query.insert.mockResolvedValue({ error: null });
    dbFactory.mockReturnValue({ from: vi.fn(() => query) });
  });
  it("returns defaults and scopes reads to the authenticated owner", async () => {
    const response = await GET(new NextRequest("http://localhost"));
    expect(await response.json()).toEqual({ rules: rules(), version: null });
    expect(query.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("reviews without writes and proposes a final scheme for shared keywords", async () => {
    const draft = rules(); draft[2].keywords.push("coffee");
    const response = await POST(request({ action: "review", rules: draft, titles: ["Urgent meeting"] }));
    const value = await response.json();
    expect(value.changes).toHaveLength(1); expect(value.ambiguous[0].winner).toBe(draft[7].name);
    expect(dbFactory).not.toHaveBeenCalled();
  });
  it("requires explicit confirmation and refuses silently changed rules", async () => {
    expect((await POST(request({ action: "confirm", rules: rules(), expectedVersion: null }))).status).toBe(400);
    const draft = rules(); draft[2].keywords.push("coffee");
    expect((await POST(request({ action: "confirm", confirmed: true, rules: draft, expectedVersion: null }))).status).toBe(409);
    expect(query.insert).not.toHaveBeenCalled();
  });
  it("persists only the confirmed final proposal with authenticated ownership", async () => {
    const draft = rules(); draft[2].keywords.push("coffee");
    const final = reviewCalendarColorScheme(draft).rules;
    const response = await POST(request({ action: "confirm", confirmed: true, rules: final, expectedVersion: null, user_id: "someone-else" }));
    expect(response.status).toBe(200);
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: "owner", rules_json: final }));
  });
  it("rejects competing first saves and stale versions", async () => {
    query.insert.mockResolvedValueOnce({ error: { code: "23505" } });
    expect((await POST(request({ action: "confirm", confirmed: true, rules: rules(), expectedVersion: null }))).status).toBe(409);
    const version = "12345678-1234-1234-1234-123456789012";
    expect((await POST(request({ action: "confirm", confirmed: true, rules: rules(), expectedVersion: version }))).status).toBe(409);
    expect(query.eq).toHaveBeenCalledWith("version", version);
    expect(query.eq).toHaveBeenCalledWith("user_id", "owner");
  });
  it("rejects anonymous reads and writes before database access", async () => {
    auth.mockRejectedValue(new Error("Unauthorized"));
    expect((await GET(new NextRequest("http://localhost"))).status).toBe(401);
    expect((await POST(request({ action: "review", rules: rules() }))).status).toBe(401);
    expect(dbFactory).not.toHaveBeenCalled();
  });
  it("rejects invalid names and malformed JSON", async () => {
    const draft = rules(); draft[0].name = "";
    expect((await POST(request({ action: "review", rules: draft }))).status).toBe(400);
    expect((await POST(new NextRequest("http://localhost", { method: "POST", body: "{" }))).status).toBe(400);
  });
});