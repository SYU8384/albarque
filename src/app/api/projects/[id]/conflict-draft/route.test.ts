import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({current:vi.fn(), existing:vi.fn(), generate:vi.fn()}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({id:"owner"}), authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/project-correspondence", async original => ({
  ...await original<typeof import("@/lib/server/project-correspondence")>(), getProjectCorrespondence:m.current,
}));
vi.mock("@/lib/server/email-drafts", () => ({generateDraftForEmailMessage:m.generate,getReplyDraftForMessage:m.existing}));
import { POST } from "./route";
const venue = "35000000-0000-4000-8000-000000000003";
const project = "35000000-0000-4000-8000-000000000020";
const history = {emails:[], unavailableCount:0,handoff:{status:"Room is Thursday; speakers can attend Friday.",nextStep:"Ask the venue to move.",conflictReply:{messageId:venue}}};
const call = (messageId=venue) => POST(new NextRequest("http://localhost/api/projects/"+project+"/conflict-draft",{method:"POST",body:JSON.stringify({messageId})}),{params:Promise.resolve({id:project})});
beforeEach(()=>{vi.resetAllMocks();m.current.mockResolvedValue(history);});
it("prepares the reply in the selected counterpart's thread using the saved project facts",async()=>{
  m.generate.mockResolvedValue({id:"draft"});
  expect((await call()).status).toBe(200);
  expect(m.current).toHaveBeenCalledWith("owner",project,true,{activeOnly:true});
  expect(m.generate).toHaveBeenCalledWith("owner",venue,expect.objectContaining({instructions:expect.stringContaining("speakers can attend Friday")}));
  m.current.mockResolvedValueOnce(null);
  await expect(m.generate.mock.calls[0][2].beforePersist()).rejects.toThrow("changed");
});
it("reuses the existing draft",async()=>{
  m.existing.mockResolvedValue({id:"edited"});
  expect(await (await call()).json()).toEqual({draftId:"edited",messageId:venue});
  expect(m.generate).not.toHaveBeenCalled();
});
it("refuses a different thread, a new unprocessed reply or inaccessible project evidence",async()=>{
  expect((await call(project)).status).toBe(409);
  m.current.mockResolvedValueOnce({...history,emails:[{fromLinkedConversation:true}]}).mockResolvedValueOnce({...history,unavailableCount:1});
  expect((await call()).status).toBe(409);
  expect((await call()).status).toBe(409);
  expect(m.generate).not.toHaveBeenCalled();
});
