import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m=vi.hoisted(()=>({auth:vi.fn(),load:vi.fn(),settings:vi.fn(),apply:vi.fn()}));
vi.mock("@/lib/server/supabase-server",()=>({requireAuthenticatedUser:m.auth,authApiErrorResponse:(e:Error)=>e.message==="unauthorized"?{status:401,body:{error:"Unauthorized"}}:undefined}));
vi.mock("@/lib/server/workspace-store",()=>({getWorkspaceForUser:m.load,updateWorkspaceSettings:m.settings}));
vi.mock("@/lib/server/workspace-mutation-store",()=>({applyWorkspaceMutationAction:m.apply}));
import { POST } from "./route";
beforeEach(()=>{vi.clearAllMocks();m.auth.mockResolvedValue({id:"owner"});m.load.mockResolvedValue({notes:[],onboardingComplete:false});m.apply.mockResolvedValue({appliedRefs:[]});m.settings.mockResolvedValue(undefined);});
it("completes manual setup for the authenticated owner without inference",async()=>{
 const response=await POST(new NextRequest("http://local/api/workspace/manual-setup",{method:"POST",body:JSON.stringify({userId:"foreign"})}));
 expect(response.status).toBe(200);
 expect(m.apply).toHaveBeenCalledWith("owner",expect.objectContaining({action:"apply",mutation:expect.objectContaining({kind:"create_note",title:"AGENTS.md",folderPath:"OpenClaw",noteType:"skill"})}));
 expect(m.settings).toHaveBeenCalledWith("owner",{onboardingComplete:true});
});
it("preserves an existing user-authored baseline on repeated setup",async()=>{
 m.load.mockResolvedValue({notes:[{id:"existing",title:"AGENTS.md",noteType:"skill",bodyMd:"Owner instructions"}]});
 expect((await POST(new NextRequest("http://local",{method:"POST"}))).status).toBe(200);
 expect(m.apply).not.toHaveBeenCalled();
});
it("rejects anonymous setup without writes",async()=>{
 m.auth.mockRejectedValue(new Error("unauthorized"));
 expect((await POST(new NextRequest("http://local",{method:"POST"}))).status).toBe(401);
 expect(m.settings).not.toHaveBeenCalled();expect(m.apply).not.toHaveBeenCalled();
});

it("writes volunteered details into baseline memory for basic setup and preserves guide continuity",async()=>{
 const answers={agentName:"Nova",personalProfile:{preferredName:"Alex",about:"Teacher and photographer",birthdayMonth:9,birthdayDay:10,mbti:"INFJ",friendlyTeasing:true}};
 m.load.mockResolvedValue({notes:[],bootstrapAnswers:answers,localePreference:"en"});
 expect((await POST(new NextRequest("http://local",{method:"POST"}))).status).toBe(200);
 expect(m.apply).toHaveBeenCalledWith("owner",expect.objectContaining({mutation:expect.objectContaining({bodyMd:expect.stringContaining("Teacher and photographer")})}));
 expect(m.settings).toHaveBeenCalledWith("owner",{onboardingComplete:true,bootstrapAnswers:{...answers,introductionStatus:"pending"}});
});

it("repairs the legacy slash-folder baseline without replacing its body",async()=>{
 m.load.mockResolvedValue({notes:[{id:"legacy",title:"AGENTS.md",folderPath:"/",noteType:"skill",bodyMd:"Owner instructions"}]});
 expect((await POST(new NextRequest("http://local",{method:"POST"}))).status).toBe(200);
 expect(m.apply).toHaveBeenCalledWith("owner",{action:"apply",mutation:{kind:"update_note",noteId:"legacy",patch:{noteType:"skill",folderPath:"OpenClaw"}}});
});
