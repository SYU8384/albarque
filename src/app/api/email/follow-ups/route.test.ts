import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), freshness: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => {
  const q = { select: () => q, eq: mocks.eq, maybeSingle: mocks.maybeSingle }; mocks.eq.mockReturnValue(q);
  return { rpc: mocks.rpc, from: () => q };
} }));
vi.mock("@/lib/server/email-draft-freshness",()=>({syncDraftFreshnessAfterTriage:mocks.freshness}));
import { GET, POST } from "./route";
const id = "11111111-1111-4111-8111-111111111111";
const request = (body: unknown) => new NextRequest("http://localhost/api/email/follow-ups", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); mocks.freshness.mockResolvedValue(undefined); mocks.auth.mockResolvedValue({ id: "owner" }); mocks.maybeSingle.mockResolvedValue({ data: { id }, error: null }); mocks.rpc.mockResolvedValue({ data: { enabled: true, items: [] }, error: null }); });
it("derives mutation ownership from the session and preserves revision preconditions", async () => {
  expect((await POST(request({ expectedOwnerId: "owner", userId: "attacker", messageId: id, action: "schedule", expectedRevision: 3, dueAt: new Date(Date.now()+86400000).toISOString(), note: "Waiting for reply" }))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("om_email_follow_up_command", expect.objectContaining({ p_user_id: "owner", p_message_id: id, p_expected_revision: 3, p_action: "schedule", p_note: "Waiting for reply" }));
});
it("rejects stale editors and invalid dates without touching storage", async () => {
  expect((await POST(request({ expectedOwnerId: "other" }))).status).toBe(409);
  expect((await POST(request({ expectedOwnerId: "owner", messageId: id, action: "schedule", expectedRevision: 0, dueAt: "yesterday" }))).status).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("checks source ownership before reading details and scopes list queries by mailbox", async () => {
  expect((await GET(new NextRequest(`http://localhost/api/email/follow-ups?messageId=${id}`))).status).toBe(200);
  expect(mocks.eq).toHaveBeenCalledWith("user_id", "owner");
  mocks.maybeSingle.mockResolvedValue({ data: null, error: null }); mocks.rpc.mockClear();
  expect((await GET(new NextRequest(`http://localhost/api/email/follow-ups?messageId=${id}`))).status).toBe(404);
  expect(mocks.rpc).not.toHaveBeenCalled();
  await GET(new NextRequest(`http://localhost/api/email/follow-ups?scope=waiting&accountId=${id}&offset=20`));
  expect(mocks.rpc).toHaveBeenCalledWith("om_email_follow_up_list", { p_user_id: "owner", p_scope: "waiting", p_account_ids: [id], p_offset: 20 });
});
it("paginates without silently dropping the 21st result", async () => {
  mocks.rpc.mockResolvedValue({ data: { enabled: true, items: Array.from({length:21},(_,i)=>({message_id:String(i)})) }, error: null });
  const payload = await (await GET(new NextRequest("http://localhost/api/email/follow-ups?offset=40"))).json();
  expect(payload.items).toHaveLength(20); expect(payload.nextOffset).toBe(60);
});
it("distinguishes an older schema, storage failure and concurrency conflict", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "PGRST202" } });
  expect(await (await GET(new NextRequest("http://localhost/api/email/follow-ups"))).json()).toEqual({ enabled: false });
  mocks.rpc.mockResolvedValue({ error: { code: "XX000", message: "sensitive backend data" } });
  const failure = await GET(new NextRequest("http://localhost/api/email/follow-ups")); expect(failure.status).toBe(503);
  expect(await failure.text()).not.toContain("sensitive");
  mocks.rpc.mockResolvedValue({ error: { code: "40001" } });
  expect((await POST(request({ expectedOwnerId: "owner", messageId: id, action: "complete", expectedRevision: 2 }))).status).toBe(409);
});

it("invalidates source and latest-reply draft freshness after atomic resolution",async()=>{
 const reply="22222222-2222-4222-8222-222222222222";
 mocks.rpc.mockResolvedValue({data:{enabled:true,followUp:{state:"completed",received_message_id:reply}},error:null});
 expect((await POST(request({expectedOwnerId:"owner",messageId:id,action:"complete",expectedRevision:2}))).status).toBe(200);
 expect(mocks.freshness.mock.calls.map(call=>call.slice(0,2))).toEqual([["owner",id],["owner",reply]]);
});
