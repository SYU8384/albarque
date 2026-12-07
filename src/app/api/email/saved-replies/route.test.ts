import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const mocks = vi.hoisted(() => ({ auth: vi.fn(), calls: [] as Array<[string, ...unknown[]]>, result: { data: null, error: null } as Result }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => {
      mocks.calls.push(["from", table]);
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "insert", "update", "delete", "eq", "order"]) {
        builder[name] = (...args: unknown[]) => { mocks.calls.push([name, ...args]); return builder; };
      }
      builder.single = () => Promise.resolve(mocks.result);
      builder.maybeSingle = () => Promise.resolve(mocks.result);
      builder.then = (resolve: (value: Result) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(mocks.result).then(resolve, reject);
      return builder;
    },
  }),
}));
import { GET, POST } from "./route";
import { DELETE, PATCH } from "./[id]/route";

const OWNER = "owner-1";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const REPLY = "33333333-3333-4333-8333-333333333333";
const row = { id: REPLY, account_id: null, language: null, name: "Thanks", body: "Thanks {name}", position: 0, updated_at: "2026-12-06T00:00:00Z" };
const url = "http://localhost/api/email/saved-replies";
const json = (method: string, body: unknown, path = url) => new NextRequest(path, { method, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const called = (name: string) => mocks.calls.filter(call => call[0] === name);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.auth.mockResolvedValue({ id: OWNER });
  mocks.result = { data: [row], error: null };
});

describe("GET /api/email/saved-replies", () => {
  it("lists only the signed-in owner's replies, in saved order", async () => {
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, replies: [{ id: REPLY, accountId: null, language: null, name: "Thanks", body: "Thanks {name}", position: 0, updatedAt: row.updated_at }] });
    expect(called("from")).toEqual([["from", "email_saved_replies"]]);
    expect(called("eq")).toEqual([["eq", "user_id", OWNER]]);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("reports a database without the table as not enabled, and other failures as unavailable", async () => {
    mocks.result = { data: null, error: { code: "PGRST205" } };
    expect(await (await GET(new NextRequest(url))).json()).toEqual({ enabled: false, replies: [] });
    mocks.result = { data: null, error: { code: "XX000" } };
    expect((await GET(new NextRequest(url))).status).toBe(503);
  });

  it("refuses signed-out requests", async () => {
    mocks.auth.mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
    expect((await GET(new NextRequest(url))).status).toBeGreaterThanOrEqual(400);
    expect(called("from")).toEqual([]);
  });
});

describe("POST /api/email/saved-replies", () => {
  it("writes for the session owner, never a user id from the body", async () => {
    mocks.result = { data: row, error: null };
    const response = await POST(json("POST", { userId: "attacker", user_id: "attacker", expectedOwnerId: OWNER, name: " Thanks ", body: "Thanks {name}", accountId: ACCOUNT, language: "EN" }));
    expect(response.status).toBe(201);
    expect(called("insert")).toEqual([["insert", { user_id: OWNER, account_id: ACCOUNT, language: "en", name: "Thanks", body: "Thanks {name}" }]]);
  });

  it("refuses a stale owner and invalid input before writing", async () => {
    expect((await POST(json("POST", { expectedOwnerId: "someone-else", name: "A", body: "b" }))).status).toBe(409);
    const invalid = await POST(json("POST", { expectedOwnerId: OWNER, name: "A", body: "b".repeat(5001) }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ field: "body" });
    expect(called("insert")).toEqual([]);
  });

  it("maps the 50-reply limit and another owner's mailbox to clear errors", async () => {
    mocks.result = { data: null, error: { code: "P0001", message: "[saved_reply_limit] You can keep up to 50 saved replies." } };
    const limited = await POST(json("POST", { expectedOwnerId: OWNER, name: "A", body: "b" }));
    expect(limited.status).toBe(409);
    expect(await limited.json()).toMatchObject({ code: "limit" });
    mocks.result = { data: null, error: { code: "23503", message: "[account_not_found] Mail account not found." } };
    const foreign = await POST(json("POST", { expectedOwnerId: OWNER, name: "A", body: "b", accountId: ACCOUNT }));
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toMatchObject({ field: "account" });
  });
});

describe("PATCH and DELETE /api/email/saved-replies/[id]", () => {
  it("changes a reply only within the owner's rows", async () => {
    mocks.result = { data: { ...row, name: "Renamed" }, error: null };
    const response = await PATCH(json("PATCH", { expectedOwnerId: OWNER, name: "Renamed", body: "Thanks {name}", accountId: null, position: 2 }, `${url}/${REPLY}`), params(REPLY));
    expect(response.status).toBe(200);
    expect(called("update")).toEqual([["update", { name: "Renamed", body: "Thanks {name}", account_id: null, language: null, position: 2 }]]);
    expect(called("eq")).toEqual([["eq", "user_id", OWNER], ["eq", "id", REPLY]]);
  });

  it("answers not found for another owner's reply instead of changing it", async () => {
    mocks.result = { data: null, error: null };
    expect((await PATCH(json("PATCH", { expectedOwnerId: OWNER, name: "X", body: "y" }, `${url}/${REPLY}`), params(REPLY))).status).toBe(404);
    mocks.result = { data: [], error: null };
    expect((await DELETE(new NextRequest(`${url}/${REPLY}?expectedOwnerId=${OWNER}`, { method: "DELETE" }), params(REPLY))).status).toBe(404);
    expect(called("eq").filter(call => call[1] === "user_id").every(call => call[2] === OWNER)).toBe(true);
  });

  it("deletes the owner's reply and refuses stale owners and malformed ids", async () => {
    mocks.result = { data: [{ id: REPLY }], error: null };
    const response = await DELETE(new NextRequest(`${url}/${REPLY}?expectedOwnerId=${OWNER}`, { method: "DELETE" }), params(REPLY));
    expect(response.status).toBe(200);
    expect(called("delete")).toHaveLength(1);
    expect((await DELETE(new NextRequest(`${url}/${REPLY}?expectedOwnerId=other`, { method: "DELETE" }), params(REPLY))).status).toBe(409);
    expect((await DELETE(new NextRequest(`${url}/x?expectedOwnerId=${OWNER}`, { method: "DELETE" }), params("x"))).status).toBe(404);
    expect((await PATCH(json("PATCH", { expectedOwnerId: "other", name: "X", body: "y" }, `${url}/${REPLY}`), params(REPLY))).status).toBe(409);
    expect(called("delete")).toHaveLength(1);
    expect(called("update")).toEqual([]);
  });
});
