import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks=vi.hoisted(()=>({auth:vi.fn(),save:vi.fn(),get:vi.fn(),categories:vi.fn(),visibility:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:mocks.auth,authApiErrorResponse:(e:Error)=>e.message==="unauthorized"?{status:401,body:{error:"Unauthorized"}}:null}));
vi.mock("@/lib/server/work-suggestion-store",()=>({saveSuggestionPreference:mocks.save,getSuggestionPreferences:mocks.get,getSuggestionView:mocks.categories,saveSuggestionVisibility:mocks.visibility}));
import { GET,PUT } from "./route";
describe("suggestion settings API",()=>{
 it("loads the complete catalog and saves visibility under authenticated identity",async()=>{
  mocks.auth.mockResolvedValue({id:"u"});mocks.get.mockResolvedValue({globalMode:"balanced",rules:[]});
  mocks.categories.mockResolvedValue({categories:[{id:"v",name:"Vercel"}],visibility:{categories:{v:true},showUncategorized:true}});
  expect((await (await GET(new NextRequest("http://localhost"))).json()).categories[0].name).toBe("Vercel");
  mocks.visibility.mockResolvedValue({visibilitySaved:true});
  expect((await PUT(new NextRequest("http://localhost/api/work/suggestion-settings",{method:"PUT",body:JSON.stringify({scope:"visibility",categoryId:"v",visible:false,userId:"other"})}))).status).toBe(200);
  expect(mocks.visibility).toHaveBeenCalledWith("u",expect.objectContaining({categoryId:"v",visible:false}));
 });
 it("requires authentication for reads and writes",async()=>{
  mocks.auth.mockRejectedValue(new Error("unauthorized"));
  expect((await GET(new NextRequest("http://localhost"))).status).toBe(401);
  expect((await PUT(new NextRequest("http://localhost/api/work/suggestion-settings",{method:"PUT",body:"{}"}))).status).toBe(401);
 });
 it("takes tenant identity only from authentication",async()=>{
  mocks.auth.mockResolvedValue({id:"authenticated-user"});mocks.save.mockResolvedValue({undo:{scope:"global",mode:"balanced"}});
  const response=await PUT(new NextRequest("http://localhost/api/work/suggestion-settings",{method:"PUT",body:JSON.stringify({userId:"other",scope:"global",mode:"off"})}));
  expect(response.status).toBe(200);expect(mocks.save).toHaveBeenCalledWith("authenticated-user",expect.objectContaining({scope:"global",mode:"off"}));
 });
});
