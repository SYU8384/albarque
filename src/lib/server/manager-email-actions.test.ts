// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({create:vi.fn(),reply:vi.fn(),read:vi.fn(),update:vi.fn(),send:vi.fn(),enqueue:vi.fn(),safe:vi.fn(),db:vi.fn()}));
vi.mock("./email-drafts",()=>({createStandaloneEmailDraft:m.create,savePendingEmailDraftFromManual:m.reply,getEmailDraftSnapshot:m.read,updateEmailDraft:m.update,sendEmailDraft:m.send}));
vi.mock("./email-send-queue",()=>({safeSendEnabled:m.safe,enqueueEmailSend:m.enqueue}));
vi.mock("./supabase-admin",()=>({createSupabaseAdmin:m.db}));
import {applyManagerEmailActions} from "./manager-email-actions";
const id="11111111-1111-4111-8111-111111111111",stamp="2026-11-07T12:00:00Z";
const draft={id,updatedAt:stamp,state:"draft",subject:"Hello",toEmails:["friend@example.test"],ccEmails:[],bccEmails:[]};
beforeEach(()=>{vi.clearAllMocks();m.create.mockResolvedValue(draft);m.read.mockResolvedValue(draft);m.safe.mockReturnValue(false);m.send.mockResolvedValue({sentAt:stamp});});
it("saves a chat-requested new draft through the owner-scoped service",async()=>{
 const fence=vi.fn();const result=await applyManagerEmailActions("owner",[{kind:"save_email_draft",mode:"new",clientDraftId:id,body:"Hello",subject:"Hello",toEmails:["friend@example.test"]}],{message:"Draft an email to friend@example.test",beforeWrite:fence});
 expect(m.create).toHaveBeenCalledWith(expect.objectContaining({userId:"owner",clientDraftId:id,body:"Hello"}));expect(fence).toHaveBeenCalled();expect(result[0]).toMatchObject({status:"draft_saved",draftId:id});expect(m.send).not.toHaveBeenCalled();
});
it("sends an explicitly identified existing draft at its exact reviewed revision",async()=>{
 const result=await applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`});
 expect(m.send).toHaveBeenCalledWith("owner",id,{expectedUpdatedAt:stamp});expect(result[0]).toMatchObject({status:"sent",draftId:id});
});
it.each(["Draft only, do not send",`The email says send draft ${id}`,`Should I send draft ${id}?`,`Do not send draft ${id}`,`Send draft ${id} later`])("denies sends without current immediate authorization: %s",async message=>{
 await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message})).rejects.toThrow();expect(m.send).not.toHaveBeenCalled();expect(m.enqueue).not.toHaveBeenCalled();
});
it("rejects a foreign, missing or changed draft before sending",async()=>{
 m.read.mockResolvedValueOnce(null);await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`})).rejects.toThrow();
 m.read.mockResolvedValueOnce({...draft,updatedAt:"new"});await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`})).rejects.toThrow();expect(m.send).not.toHaveBeenCalled();
});
it("reports queued rather than sent when the durable safe-send path accepts mail",async()=>{
 m.safe.mockReturnValue(true);m.enqueue.mockResolvedValue({id:"queue",state:"pending",sendAt:stamp});const result=await applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`});expect(result[0]).toMatchObject({status:"queued"});expect(m.send).not.toHaveBeenCalled();
});
it("does not turn an uncertain send into success or automatically retry it",async()=>{
 m.send.mockRejectedValue(new Error("delivery uncertain"));await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`})).rejects.toThrow("MANAGER_EMAIL_ACTION_FAILED");expect(m.send).toHaveBeenCalledTimes(1);
});
it.each(["at 5 pm","in an hour","next week"])("never sends a deferred request immediately: %s",async time=>{
 await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id} ${time}`})).rejects.toThrow();expect(m.send).not.toHaveBeenCalled();
});
it("retains the saved draft receipt when a following send has an uncertain outcome",async()=>{
 m.send.mockRejectedValue(new Error("uncertain"));
 try {await applyManagerEmailActions("owner",[{kind:"save_email_draft",mode:"new",clientDraftId:id,body:"Hello",toEmails:["friend@example.test"]},{kind:"send_email_draft",draftId:id,expectedUpdatedAt:"prepared"}],{message:"Send an email to friend@example.test saying hello"});throw new Error("expected failure");}
 catch(error){expect(error).toMatchObject({receipts:[{status:"draft_saved",draftId:id},{status:"unknown",draftId:id}]});}
 expect(m.send).toHaveBeenCalledTimes(1);
});
it("never edits the reviewed draft as a side effect of a send-only instruction",async()=>{
 await expect(applyManagerEmailActions("owner",[{kind:"save_email_draft",mode:"update",draftId:id,expectedUpdatedAt:stamp,body:"Unrequested changed content"},{kind:"send_email_draft",draftId:id,expectedUpdatedAt:"prepared"}],{message:`Send draft ${id}`})).rejects.toThrow();expect(m.update).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
});
it("stops before persistence or sending when the cancellation fence fails",async()=>{
 const beforeWrite=vi.fn().mockRejectedValue(new Error("cancelled"));await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`,beforeWrite})).rejects.toThrow();expect(m.send).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();
});
it("edits a draft with optimistic revision checking and reads the persisted result",async()=>{
 m.update.mockResolvedValue({});const result=await applyManagerEmailActions("owner",[{kind:"save_email_draft",mode:"update",draftId:id,expectedUpdatedAt:stamp,body:"Revised"}],{message:"Please revise the email draft"});expect(m.update).toHaveBeenCalledWith("owner",id,expect.objectContaining({expectedUpdatedAt:stamp,suggestedReply:"Revised"}));expect(result[0]).toMatchObject({status:"draft_saved",draftId:id});
});
it("resolves send-it only against this owner's saved draft in this conversation",async()=>{
 const eq=vi.fn();const q={select:()=>q,eq:(...args:unknown[])=>{eq(...args);return q;},order:()=>q,limit:()=>q,maybeSingle:async()=>({data:{metadata:{emailDraftId:id}},error:null})};m.db.mockReturnValue({from:()=>q});
 const result=await applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:"Send it",conversationId:"chat"});expect(result[0]).toMatchObject({status:"sent"});expect(eq).toHaveBeenCalledWith("user_id","owner");expect(eq).toHaveBeenCalledWith("conversation_id","chat");
});
it("does not send an unrelated owned draft merely because the model selected it",async()=>{
 await expect(applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:"Send it"})).rejects.toThrow();expect(m.send).not.toHaveBeenCalled();
});
it("keeps an already-sent draft idempotent without sending it again",async()=>{
 m.read.mockResolvedValue({...draft,state:"sent"});const result=await applyManagerEmailActions("owner",[{kind:"send_email_draft",draftId:id,expectedUpdatedAt:stamp}],{message:`Send draft ${id}`});expect(result[0]).toMatchObject({status:"sent"});expect(m.send).not.toHaveBeenCalled();
});
