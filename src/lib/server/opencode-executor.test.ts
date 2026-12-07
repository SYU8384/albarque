// @vitest-environment node
import {expect,it,vi} from "vitest";
import {openCodeExecutor,openCodeTaskIds,openCodeTenant} from "./opencode-executor";
const id="11111111-1111-4111-8111-111111111111", user="22222222-2222-4222-8222-222222222222";
const tenant={baseUrl:"https://runtime.test",authorization:"Bearer private",directory:"/isolated/owner",agent:"manager",providerIds:{account:"dedicated-provider"}};
const json=(data:unknown)=>new Response(JSON.stringify({data}));
it("uses V2 durable IDs, exact model and restrictive permissions",async()=>{
 const ids=openCodeTaskIds(id);const fetcher=vi.fn().mockResolvedValue(json({id:ids.sessionId}));
 await openCodeExecutor(tenant,fetcher).create(id,user,"Research",{providerID:"dedicated-provider",id:"model"});
 const body=JSON.parse(fetcher.mock.calls[0][1].body);
 expect(fetcher.mock.calls[0][0]).toBe("https://runtime.test/api/session");expect(body).toMatchObject({id:ids.sessionId,location:{directory:tenant.directory},metadata:{albarqueUserId:user},model:{providerID:"dedicated-provider",id:"model"}});
 expect(body.permissions).toEqual([{action:"*",resource:"*",effect:"deny"},{action:"albarque_*",resource:"*",effect:"allow"}]);
});
it("rejects another owner's session before execution",async()=>{
 const ids=openCodeTaskIds(id);const fetcher=vi.fn().mockResolvedValue(json({id:ids.sessionId,metadata:{albarqueTaskId:id,albarqueUserId:"foreign"}}));
 await expect(openCodeExecutor(tenant,fetcher).verify(ids.sessionId,id,user)).rejects.toThrow("OPENCODE_SESSION_OWNER_MISMATCH");
});
it("recovers by reading persisted completion instead of submitting again",async()=>{
 const fetcher=vi.fn().mockResolvedValueOnce(json([{type:"idle",outcome:"succeeded"},{type:"assistant",time:{completed:1},content:[{type:"text",text:'{"reply":"done"}'}],tokens:{input:1,output:2}}])).mockResolvedValueOnce(json({id:openCodeTaskIds(id).sessionId,tokens:{input:7,output:8}}));
 expect(await openCodeExecutor(tenant,fetcher).poll(openCodeTaskIds(id).sessionId)).toMatchObject({state:"succeeded",text:'{"reply":"done"}',usage:{input:7}});
 expect(fetcher.mock.calls[0][1].method).toBe("GET");
});
it("classifies a lost transport as unknown and never retries",async()=>{
 const fetcher=vi.fn().mockRejectedValue(new Error("private URL or network details"));
 await expect(openCodeExecutor(tenant,fetcher).prompt("ses_test",id,"task")).rejects.toThrow("OPENCODE_REQUEST_UNCONFIRMED");expect(fetcher).toHaveBeenCalledTimes(1);
});
it("refuses shared tenant directories",()=>{
 expect(()=>openCodeTenant(user,{ALBARQUE_OPENCODE_TENANTS:JSON.stringify({[user]:tenant,other:tenant})})).toThrow("OPENCODE_TENANT_DIRECTORY_SHARED");
});
