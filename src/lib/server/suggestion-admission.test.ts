import {describe,it,expect,vi} from "vitest";
import {suggestionObservationKey,preserveSuggestionEdits,reserveSuggestionObservation} from "./suggestion-admission";
import {decideSuggestionGroup} from "./suggestion-identity";
import type {ProposedWorkspaceMutation} from "@/lib/types";
const task=(date:string):ProposedWorkspaceMutation=>({id:"m1",kind:"create_task",task:{title:"Weekly review",status:"open",dueAt:date}});
describe("suggestion admission",()=>{
 it("keeps recurring occurrences and changed targets distinct while stable retries reuse a reservation",()=>{
  const a=task("2026-10-22T09:00:00Z"),b=task("2026-10-29T09:00:00Z");
  expect(suggestionObservationKey("same",a)).not.toBe(suggestionObservationKey("same",b));
  expect(suggestionObservationKey("same",a)).toBe(suggestionObservationKey("same",{...a,id:"retry",reason:"new explanation"}));
  expect(suggestionObservationKey("different-source",a)).not.toBe(suggestionObservationKey("same",a));
 });
 it("preserves nested owner edits without dropping new evidence",()=>{
  const old:ProposedWorkspaceMutation={id:"old",kind:"create_contact",contact:{label:"Owner name",kind:"collaborator",status:"active",notes:"Owner notes",localizedLabels:{ja:"保存名"}}};
  const incoming:ProposedWorkspaceMutation={id:"new",kind:"create_contact",contact:{label:"Extracted name",kind:"collaborator",status:"active",notes:"Extracted notes",localizedLabels:{ja:"別名"},email:"new@example.invalid"},evidence:["New source"]};
  const result=preserveSuggestionEdits(old,incoming,["contact.label","contact.notes","contact.localizedLabels.ja"]);
  expect(result).toMatchObject({id:"new",contact:{label:"Owner name",notes:"Owner notes",localizedLabels:{ja:"保存名"},email:"new@example.invalid"},evidence:["New source"]});
  expect(incoming.contact.label).toBe("Extracted name");
 });
 it("reserves through the owner-scoped database boundary and propagates failures",async()=>{
  const rpc=vi.fn().mockResolvedValue({error:{message:"Reservation unavailable"}});
  await expect(reserveSuggestionObservation("owner","key","chat","source","Title",task("2026-10-22"),{from:vi.fn(),rpc} as never)).rejects.toThrow("Reservation unavailable");
  expect(rpc).toHaveBeenCalledWith("om_reserve_suggestion",expect.objectContaining({p_user_id:"owner",p_key:"key"}));
 });
 it("requires a full versioned identity decision and sends only the signed-in owner",async()=>{
  const rpc=vi.fn().mockResolvedValue({data:"survivor",error:null});
  const db={from:vi.fn(),rpc} as never;
  await expect(decideSuggestionGroup("owner","11111111-1111-4111-8111-111111111111",{version:1,members:[],decision:"same"},db)).rejects.toThrow("Refresh");
  expect(rpc).not.toHaveBeenCalled();
  await decideSuggestionGroup("owner","11111111-1111-4111-8111-111111111111",{version:2,members:[{id:"22222222-2222-4222-8222-222222222222",updatedAt:"2026-10-21T00:00:00Z"}],savedRecords:[{id:"33333333-3333-4333-8333-333333333333",updatedAt:"2026-10-21T00:00:00Z"}],decision:"separate"},db);
  expect(rpc).toHaveBeenCalledWith("om_decide_suggestion_group",expect.objectContaining({p_user_id:"owner",p_version:2,p_decision:"separate"}));
 });
});
