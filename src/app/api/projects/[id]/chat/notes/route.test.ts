// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({owned:true,extract:vi.fn(),query:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:async()=>({id:"owner"}),authApiErrorResponse:()=>undefined}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({from:()=>{const q={select:()=>q,eq:(...args:unknown[])=>{mocks.query(...args);return q},neq:()=>q,maybeSingle:async()=>({data:mocks.owned?{id:"project"}:null,error:null})};return q}})}));
vi.mock("@/lib/server/sent-review-attachments",()=>({extractReviewAttachment:mocks.extract}));
import {POST} from "./route";
const id="10000000-0000-4000-8000-000000000001",context={params:Promise.resolve({id})};
const request=(filename="notes.txt",data="Meeting notes")=>{const form=new FormData();form.set("file",new File([data],filename));return new NextRequest("http://localhost/api/projects/"+id+"/chat/notes",{method:"POST",body:form})};
beforeEach(()=>{vi.clearAllMocks();mocks.owned=true;mocks.extract.mockResolvedValue({status:"read",sections:[{location:"Text",text:"Meeting notes"}],truncated:false})});
it("checks project ownership before reading uploaded bytes",async()=>{mocks.owned=false;expect((await POST(request(),context)).status).toBe(404);expect(mocks.query).toHaveBeenCalledWith("user_id","owner");expect(mocks.extract).not.toHaveBeenCalled()});
it("returns readable note text without storing an original binary",async()=>{const response=await POST(request(),context);expect(response.status).toBe(200);await expect(response.json()).resolves.toEqual({filename:"notes.txt",text:"Text\nMeeting notes"});expect(mocks.extract).toHaveBeenCalledWith(expect.any(Buffer),"text/plain")});
it("rejects unsupported files without invoking a parser",async()=>{expect((await POST(request("notes.exe"),context)).status).toBe(400);expect(mocks.extract).not.toHaveBeenCalled()});
it.each([{status:"unreadable",sections:[]},{status:"read",sections:[{location:"Text",text:"partial"}],truncated:true}])("refuses incomplete evidence: %j",async result=>{mocks.extract.mockResolvedValue(result);expect((await POST(request(),context)).status).toBe(422)});
