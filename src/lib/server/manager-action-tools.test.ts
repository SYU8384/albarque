// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({create:vi.fn(),snapshot:vi.fn(),drafts:vi.fn(),accounts:vi.fn(),db:vi.fn()}));
vi.mock("./email-drafts",()=>({createStandaloneEmailDraft:m.create,getEmailDraftSnapshot:m.snapshot,listEmailMailboxDrafts:m.drafts}));
vi.mock("./mail-accounts",()=>({listMailAccounts:m.accounts}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:m.db}));
import {createManagerActionTools} from "./manager-action-tools";
const id="11111111-1111-4111-8111-111111111111";
beforeEach(()=>vi.clearAllMocks());
it("prepares drafts without writing and derives stable owner/turn-scoped IDs",async()=>{
 const args={mode:"new",body:"Hello",subject:"Hi",toEmails:["friend@example.test"]};
 const tools=createManagerActionTools("owner","turn");
 const a=await tools.execute("save_email_draft",args),b=await tools.execute("save_email_draft",args);
 expect(a).toEqual(b);expect(tools.emailActions).toHaveLength(1);expect(m.create).not.toHaveBeenCalled();
 const other=await createManagerActionTools("other","turn").execute("save_email_draft",args);expect(other).not.toEqual(a);
 const turn=await createManagerActionTools("owner","other-turn").execute("save_email_draft",args);expect(turn).not.toEqual(a);
});
it("rejects forged owners, arbitrary actions and malformed drafts",async()=>{
 const tools=createManagerActionTools("owner","turn");
 await expect(tools.execute("save_email_draft",{mode:"new",body:"Hello",userId:"foreign"})).rejects.toThrow();
 await expect(tools.execute("save_email_draft",{mode:"reply",body:"Hello"})).rejects.toThrow();
 await expect(tools.execute("send_email_draft",{draftId:id,expectedUpdatedAt:"invalid"})).rejects.toThrow();
 await expect(tools.execute("delete_everything",{})).rejects.toThrow();expect(tools.emailActions).toEqual([]);
});
it("stages real workspace mutations without claiming persistence",async()=>{
 const tools=createManagerActionTools("owner","turn"),mutation={id:"edit",kind:"update_plan",planId:id,patch:{title:"Revised"}};
 expect(await tools.execute("prepare_workspace_changes",{mutations:[mutation]})).toMatchObject({status:"prepared_not_executed"});expect(tools.workspaceMutations).toEqual([mutation]);
 await expect(tools.execute("prepare_workspace_changes",{mutations:[{...mutation,kind:"unsupported"}]})).rejects.toThrow();
});
it("reads saved draft revisions only through the owner-scoped service",async()=>{
 m.snapshot.mockResolvedValue({id,subject:"Hi",suggestedReply:"Hello",toEmails:["friend@example.test"],updatedAt:"revision",state:"draft"});
 const result=await createManagerActionTools("owner","turn").execute("read_email_draft",{draftId:id});
 expect(m.snapshot).toHaveBeenCalledWith("owner",id);expect(result).toMatchObject({updatedAt:"revision",body:"Hello"});
 m.snapshot.mockResolvedValue(null);await expect(createManagerActionTools("other","turn").execute("read_email_draft",{draftId:id})).rejects.toThrow("MANAGER_DRAFT_NOT_FOUND");
});
it("does not expose stored account credentials",async()=>{
 m.accounts.mockResolvedValue([{id,email:"owner@example.test",status:"connected",enabled:true,encrypted_credentials:"secret",lease_id:"private"}]);
 const result=await createManagerActionTools("owner","turn").execute("list_email_accounts",{});expect(JSON.stringify(result)).not.toMatch(/secret|private|encrypted_credentials/);expect(m.accounts).toHaveBeenCalledWith("owner");
});
it("pages original email text and binds every query to the owner",async()=>{
 const eq=vi.fn();const q={select:()=>q,eq:(...args:unknown[])=>{eq(...args);return q;},maybeSingle:async()=>({data:{id,sender:"sender",subject:"Subject",recipients:[],text_body:"a".repeat(16001)},error:null})};m.db.mockReturnValue({from:()=>q});
 const result=await createManagerActionTools("owner","turn").execute("read_saved_email",{messageId:id});expect(eq).toHaveBeenCalledWith("user_id","owner");expect(result).toMatchObject({nextOffset:16000});
 await expect(createManagerActionTools("owner","turn").execute("read_saved_email",{messageId:id,offset:-1})).rejects.toThrow();
});
