import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { encodeEmailSearch } from "@/lib/email-search";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), from: vi.fn(), eq: vi.fn(), order: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: mocks.rpc, from: mocks.from }) }));
import { GET, POST, DELETE } from "./route";
beforeEach(() => {
  vi.clearAllMocks(); mocks.auth.mockResolvedValue({ id: "owner" }); mocks.rpc.mockResolvedValue({ data: { version: 1 }, error: null });
  const builder = { select: () => builder, delete: () => builder, eq: mocks.eq, order: mocks.order, then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve) };
  mocks.from.mockReturnValue(builder); mocks.eq.mockReturnValue(builder); mocks.order.mockResolvedValue({ data: [], error: null });
});
const post = (body: unknown) => new NextRequest("http://localhost/api/email/searches", { method: "POST", body: JSON.stringify(body) });
it("scopes listing and deletion to the authenticated owner", async () => {
  expect((await GET(new NextRequest("http://localhost/api/email/searches"))).status).toBe(200);
  expect(mocks.eq).toHaveBeenCalledWith("user_id", "owner");
  expect((await DELETE(new NextRequest("http://localhost/api/email/searches?id=33333333-3333-4333-8333-333333333333&expectedOwnerId=owner"))).status).toBe(200);
  expect(mocks.eq).toHaveBeenCalledWith("id", "33333333-3333-4333-8333-333333333333");
});
it("saves validated full conditions using the session owner", async () => {
  const query = { q: encodeEmailSearch({ text: "合同", fileType: "pdf" as const }), unread: true, workflows: ["important"], category: ["clients"], statusSelection: ["important", "!done"] };
  const response = await POST(post({ userId: "attacker", expectedOwnerId: "owner", name: " Contracts ", query }));
  expect(response.status).toBe(201);
  expect(mocks.rpc).toHaveBeenCalledWith("om_save_email_search", expect.objectContaining({ p_user_id: "owner", p_name: "Contracts", p_query: expect.objectContaining(query) }));
});
it("rejects contradictory or mismatched status selections before writing", async () => {
  const body = { expectedOwnerId: "owner", name: "Search" };
  for (const statusSelection of [["important", "!important"], ["!fyi"], ["!spam"]]) {
    expect((await POST(post({ ...body, query: { workflows: ["important"], statusSelection } }))).status).toBe(400);
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("rejects stale owners and malformed search conditions before writing", async () => {
  expect((await POST(post({ expectedOwnerId: "other", name: "Search", query: {} }))).status).toBe(409);
  expect((await POST(post({ expectedOwnerId: "owner", name: "Search", query: { q: "om-search-v2:bad" } }))).status).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("only treats a missing capability as an older database", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "PGRST202" } });
  expect(await (await GET(new NextRequest("http://localhost/api/email/searches"))).json()).toEqual({ enabled: false, searches: [] });
  mocks.rpc.mockResolvedValue({ error: { code: "XX000" } });
  expect((await GET(new NextRequest("http://localhost/api/email/searches"))).status).toBe(503);
});
