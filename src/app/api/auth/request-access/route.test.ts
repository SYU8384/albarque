import { beforeEach, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({upsert:vi.fn(),limit:vi.fn()}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({from:()=>({upsert:m.upsert})})}));
vi.mock("@/lib/server/rate-limit",()=>({enforceFixedWindowRateLimit:m.limit,ipFromHeaders:()=>"fixture",RateLimitExceededError:class extends Error {}}));
import { POST } from "./route";
beforeEach(()=>{vi.clearAllMocks();m.upsert.mockResolvedValue({error:null});});
it("leaves existing decisions and timestamps unchanged on duplicate requests",async()=>{
 const response=await POST(new Request("https://app.example/api/auth/request-access",{method:"POST",body:JSON.stringify({email:"Person@Example.com"})}));
 expect(response.status).toBe(200);
 expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({email:"person@example.com",status:"pending"}),{onConflict:"email",ignoreDuplicates:true});
 expect(m.upsert.mock.calls[0][0]).not.toHaveProperty("requested_at");
 expect(m.limit).toHaveBeenCalledTimes(2);
});
