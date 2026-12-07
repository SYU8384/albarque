// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const m = vi.hoisted(()=>({from:vi.fn(),storage:vi.fn(),extract:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({authApiErrorResponse:()=>null,requireAuthenticatedUser:async()=>({id:"owner"})}));
vi.mock("@/lib/server/supabase-admin",()=>({createSupabaseAdmin:()=>({from:m.from,storage:{from:m.storage}})}));
vi.mock("@/lib/server/sent-review-attachments",()=>({extractReviewAttachment:m.extract}));
import {GET,POST} from "./route";
beforeEach(()=>vi.resetAllMocks());
it("requires ownership before returning original bytes",async()=>{
  const query={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),maybeSingle:async()=>({data:null})};
  m.from.mockReturnValue(query);
  const result=await GET(new NextRequest("http://localhost/api/knowledge/files?id=another-owner-file"));
  expect(query.eq).toHaveBeenCalledWith("user_id","owner");
  expect(result.status).toBe(404);expect(m.storage).not.toHaveBeenCalled();
});
it("rejects an oversized file before reading or storing it",async()=>{
  const res=await POST(new NextRequest("http://localhost/api/knowledge/files?kind=pdf&title=CV.pdf",{method:"POST",body:"%PDF-",headers:{"content-length":"5000000"}}));
  expect(res.status).toBe(413);expect(m.extract).not.toHaveBeenCalled();
});
it("writes extracted passages and rolls back the private original on a metadata failure",async()=>{
  m.extract.mockResolvedValue({status:"read",sections:[{location:"Page 1",text:"Academic CV"}]});
  const bucket={upload:vi.fn().mockResolvedValue({error:null}),remove:vi.fn().mockResolvedValue({error:null})};
  const insert=vi.fn().mockResolvedValue({error:new Error("failed")});
  m.storage.mockReturnValue(bucket);m.from.mockReturnValue({insert});
  const res=await POST(new NextRequest("http://localhost/api/knowledge/files?kind=pdf&title=CV.pdf",{method:"POST",body:"%PDF-1.7"}));
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({user_id:"owner",sections:[{location:"Page 1",text:"Academic CV"}]}));
  expect(bucket.remove).toHaveBeenCalledWith([bucket.upload.mock.calls[0][0]]);
  expect(res.status).toBe(500);
});

it("saves a task upload in the owner’s Uploaded folder",async()=>{
  m.extract.mockResolvedValue({status:"read",sections:[{location:"Page 1",text:"Task reference"}]});
  m.storage.mockReturnValue({upload:vi.fn().mockResolvedValue({error:null})});
  const insert=vi.fn().mockResolvedValue({error:null});
  m.from.mockReturnValue({insert});
  const res=await POST(new NextRequest("http://localhost/api/knowledge/files?kind=pdf&title=Brief.pdf&folder=Uploaded",{method:"POST",body:"%PDF-1.7"}));
  expect(res.status).toBe(201);
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({user_id:"owner",folder:"Uploaded",title:"Brief.pdf"}));
  const invalid=await POST(new NextRequest("http://localhost/api/knowledge/files?kind=pdf&title=Brief.pdf&folder=Other",{method:"POST",body:"%PDF-1.7"}));
  expect(invalid.status).toBe(400);
  expect(insert).toHaveBeenCalledTimes(1);
});
