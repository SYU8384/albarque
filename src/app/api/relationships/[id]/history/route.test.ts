import {beforeEach,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({fetch:vi.fn(),urls:[] as string[]}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(handler:any)=>(request:Request,context:any)=>handler({id:"owner"},request,context)}));
vi.mock("@/lib/server/supabase-admin",async()=>{const {createClient}=await import("@supabase/supabase-js");return {createSupabaseAdmin:()=>createClient("https://fixture.example.invalid","fixture-key",{auth:{persistSession:false,storageKey:crypto.randomUUID()},global:{fetch:mocks.fetch}})};});
import {GET,POST} from "./route";
beforeEach(()=>{mocks.urls.length=0;mocks.fetch.mockReset().mockImplementation(async(input:any)=>{
 const url=String(input);mocks.urls.push(url);if(url.includes("workspace_contacts"))return Response.json({id:"contact"});
 if(url.includes("workspace_mutation_audit_events")){
  const filter=new URL(url).searchParams.get("applied_refs");
  try{expect(JSON.parse(filter!.slice(3))).toEqual([{objectType:"relationship",objectId:"contact"}]);}catch{return Response.json({message:"invalid input syntax for type json"},{status:400});}
  return Response.json(new URL(url).searchParams.get("select")==="id"?{id:"audit"}:[{id:"audit",source_type:"review",command_text:"Authorized addition",undo_payload:{contactReconciliation:true,before:{notes:"Before"},after:{notes:"After"},sources:[{kind:"email",id:"source"}]},created_at:"2026-10-15"}]);
 }return Response.json(true);
});});
it("serializes a JSON-array containment filter for sourced history",async()=>{
 const response=await GET(new Request("https://app.example.invalid/api/relationships/contact/history"),{params:Promise.resolve({id:"contact"})});
 expect(response.status).toBe(200);expect((await response.json()).events[0]).toMatchObject({id:"audit",automatic:false,sources:[{kind:"email",id:"source"}]});
});
it("checks the owned contact audit with a valid JSON filter before undo",async()=>{
 const response=await POST(new Request("https://app.example.invalid/api/relationships/contact/history",{method:"POST",body:JSON.stringify({auditEventId:"audit"})}),{params:Promise.resolve({id:"contact"})});
 expect(response.status).toBe(200);expect(await response.json()).toEqual({undone:true});expect(mocks.urls.some(u=>u.includes("om_undo_contact_reconciliation"))).toBe(true);
});