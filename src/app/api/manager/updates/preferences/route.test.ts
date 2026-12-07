import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({get:vi.fn(),save:vi.fn()}));
vi.mock("@/lib/server/connected-updates",()=>({connectedSettings:m.get,saveConnectedSettings:m.save}));
vi.mock("@/lib/server/updates-notifications",()=>({pushReadiness:()=>({webpush:false,fcm:false,publicKey:null})}));
vi.mock("@/lib/server/route-envelope",()=>({withRouteAuth:(handler:Function)=>(request:unknown)=>handler({id:"owner"},request)}));
import {GET,PATCH} from "./route";
import {NextRequest} from "next/server";
import {defaultUpdatesPreferences} from "@/lib/updates-policy";
beforeEach(()=>{vi.clearAllMocks();m.get.mockResolvedValue({connected_preferences:defaultUpdatesPreferences});m.save.mockResolvedValue({connected_preferences:defaultUpdatesPreferences});});
it("reads preferences for the authenticated owner",async()=>{expect((await GET(new NextRequest("https://example.test/"))).status).toBe(200);expect(m.get).toHaveBeenCalledWith("owner");});
it("rejects unknown fields and invalid languages",async()=>{
 for(const body of [{userId:"foreign"},{language:"invalid_"},{sources:["secrets"]},{quietStart:"25:00"}])expect((await PATCH(new NextRequest("https://example.test/",{method:"PATCH",body:JSON.stringify(body)}))).status).toBe(400);
 expect(m.save).not.toHaveBeenCalled();
});
it("persists the selected language and source categories",async()=>{
 const preferences={...defaultUpdatesPreferences,languageMode:"designated",language:"ja",sources:["calendar","task"]};
 expect((await PATCH(new NextRequest("https://example.test/",{method:"PATCH",body:JSON.stringify(preferences)}))).status).toBe(200);
 expect(m.save).toHaveBeenCalledWith("owner",preferences);
});
