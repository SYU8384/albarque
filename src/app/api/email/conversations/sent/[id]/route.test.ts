import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: mocks.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: mocks.rpc }) }));
import { GET } from "./route";
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({ id: "owner" }); });
it("reads the authenticated owner's current status without creating a plan or sending mail", async () => {
 mocks.rpc.mockResolvedValue({ data: [{ triage_queue:"waiting", triage_disposition:"inbox", triage_priority:"medium", triage_flags:[], triage_reason:"Awaiting the signed contract", triage_user_locked_fields:[] }], error:null });
 const response = await GET(new NextRequest("http://localhost/api/email/conversations/sent/draft?owner=foreign"), { params:Promise.resolve({id:"draft"}) });
 expect(response.status).toBe(200); expect((await response.json()).triage.queue).toBe("waiting");
 expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("om_sent_conversation_head", {p_user:"owner",p_draft:"draft"});
});
it("shows an updating state while a confirmed projection is not available", async () => {
 mocks.rpc.mockResolvedValue({data:[],error:null});
 const response=await GET(new NextRequest("http://localhost/status"),{params:Promise.resolve({id:"draft"})});
 expect(await response.json()).toEqual({triage:null}); expect(response.headers.get("cache-control")).toContain("no-store");
});
