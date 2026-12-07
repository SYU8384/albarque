import { describe, expect, it } from "vitest";
import { personalAssessment } from "../work-suggestion-fixture";
import { suggestionTestDb } from "./work-suggestion-test-db";
import { loadSuggestionContext, prepareWorkSuggestionsForApproval, getSuggestionPreferences, saveSuggestionPreference, getSuggestionView, saveSuggestionVisibility } from "./work-suggestion-store";
describe("suggestion preferences and stale approval", () => {
  it("uses production configured mailbox identities and excludes other owners",async()=>{
    const db=suggestionTestDb({email_messages:[{user_id:"u",id:"m",sender:"a@example.com",subject:"Review",text_body:"Please review the research.",received_at:"2026-10-14"}],email_connectors:[{user_id:"u",status:"configured",from_email:"owner@example.com"},{user_id:"other",status:"configured",from_email:"foreign@example.com"},{user_id:"u",status:"pending",from_email:"unverified@example.com"}]});
    expect((await loadSuggestionContext("u","m",db as never)).identity).toEqual(["owner@example.com"]);
  });
  it("saves independent category and Uncategorized visibility with tenant isolation",async()=>{
    const db=suggestionTestDb({email_labels:[{id:"c",user_id:"u",name:"GitHub",kind:"custom",status:"active",show_in_unfiltered_inbox:true,show_in_default_work:true},{id:"x",user_id:"other",kind:"custom",status:"active"}],work_suggestion_settings:[{user_id:"u",global_mode:"personal_only"}]});
    await saveSuggestionVisibility("u",{scope:"visibility",categoryId:"c",visible:false},db as never);
    expect((await getSuggestionView("u",db as never)).visibility.categories.c).toBe(false);
    expect(db.rows.email_labels[0].show_in_unfiltered_inbox).toBe(true);
    await saveSuggestionVisibility("u",{scope:"visibility",categoryId:"uncategorized",visible:false},db as never);
    expect((await getSuggestionPreferences("u",db as never)).globalMode).toBe("personal_only");
    await expect(saveSuggestionVisibility("u",{scope:"visibility",categoryId:"x",visible:false},db as never)).rejects.toThrow("not found");
  });
  it("defaults to balanced and supports scoped undo without overwriting unrelated rules", async () => {
    const db=suggestionTestDb();
    expect((await getSuggestionPreferences("u",db as never)).globalMode).toBe("balanced");
    const result=await saveSuggestionPreference("u",{scope:"sender",value:"A <a@example.com>",mode:"off"},db as never);
    await saveSuggestionPreference("u",{scope:"email_type",value:"newsletter",mode:"off"},db as never);
    await saveSuggestionPreference("u",result.undo,db as never);
    expect((await getSuggestionPreferences("u",db as never)).rules).toEqual([expect.objectContaining({scope:"email_type"})]);
  });
  it("rejects cross-tenant categories and invalid email types",async () => {
    const db=suggestionTestDb({email_labels:[{id:"c",user_id:"other",kind:"custom",status:"active"}]});
    await expect(saveSuggestionPreference("u",{scope:"category",value:"c",mode:"off"},db as never)).rejects.toThrow("not found");
    await expect(saveSuggestionPreference("u",{scope:"email_type",value:"whatever",mode:"off"},db as never)).rejects.toThrow("Unknown");
  });
  it("blocks acceptance after suppression while preserving manual task creation",async () => {
    const db=suggestionTestDb({work_suggestion_rules:[{user_id:"u",scope:"sender",value:"a@example.com",mode:"off"}],work_suggestion_assessments:[{user_id:"u",mutation_id:"t",proposal_id:"p",source_message_id:"m",assessment:personalAssessment()}],email_messages:[{user_id:"u",id:"m",sender:"a@example.com",subject:"Report",text_body:"Alex, please send your report.",received_at:"2026-09-05"}]});
    await expect(prepareWorkSuggestionsForApproval("u",[{id:"t",kind:"create_task",task:{title:"Report",sourceEmailMessageId:"m"}}] as never,db as never)).rejects.toThrow("Suppressed");
    await expect(prepareWorkSuggestionsForApproval("u",[{id:"manual",kind:"create_task",task:{title:"Mine"}}] as never,db as never)).resolves.toBeUndefined();
  });
});

it("fingerprints source tails and linked commitments, but not category display metadata",async()=>{
 const db=suggestionTestDb({email_messages:[{user_id:"u",id:"m",sender:"a@example.com",subject:"Review",text_body:"x".repeat(12500),received_at:"2026-09-01"}],email_labels:[{user_id:"u",id:"c",kind:"custom",status:"active",name:"Research",description:"Research",counterexamples:"",updated_at:"2026-09-01",show_in_default_work:true}],email_message_labels:[{user_id:"u",message_id:"m",label_id:"c",assignment_state:"applied"}]});
 const before=await loadSuggestionContext("u","m",db as never);
 db.rows.email_labels[0].updated_at="2026-09-15";db.rows.email_labels[0].show_in_default_work=false;
 expect((await loadSuggestionContext("u","m",db as never)).fingerprint).toBe(before.fingerprint);
 db.rows.email_messages[0].text_body += "new deadline";
 expect((await loadSuggestionContext("u","m",db as never)).fingerprint).not.toBe(before.fingerprint);
});


describe("action evidence boundary", () => {
  function fixture() {
    return suggestionTestDb({email_messages:[{user_id:"u",id:"m",account_id:"a",provider:"gmail",gmail_thread_id:"thread",sender:"a@example.com",subject:"Report",text_body:"Alex, please send your report.",received_at:"2026-11-01"}]});
  }
  async function assessed(db: ReturnType<typeof fixture>) {
    const context = await loadSuggestionContext("u", "m", db as never);
    db.rows.work_suggestion_assessments = [{user_id:"u",mutation_id:"t",proposal_id:"p",source_message_id:"m",assessment:personalAssessment(),context_fingerprint:context.fingerprint}];
  }
  const task = () => [{id:"t",kind:"create_task",task:{title:"Report",sourceEmailMessageId:"m"}}];
  it("keeps identical provider thread IDs in different mailboxes and tenants separate", async () => {
    const db = fixture();
    const source = db.rows.email_messages[0];
    db.rows.email_messages.push({...source,id:"same",text_body:"Same mailbox"},{...source,id:"other-account",account_id:"b"},{...source,id:"other-provider",provider:"imap"},{...source,id:"other-owner",user_id:"other"});
    expect((await loadSuggestionContext("u","m",db as never)).sources.map(s=>s.id)).toEqual(["m","same"]);
    source.account_id = null;
    expect((await loadSuggestionContext("u","m",db as never)).sources.map(s=>s.id)).toEqual(["m"]);
  });
  it("accepts current evidence but blocks changed source content and new replies", async () => {
    const db = fixture(); await assessed(db);
    await expect(prepareWorkSuggestionsForApproval("u",task() as never,db as never)).resolves.toBeUndefined();
    db.rows.email_messages[0].text_body += " Do not send it yet.";
    await expect(prepareWorkSuggestionsForApproval("u",task() as never,db as never)).rejects.toThrow("Source evidence changed");
    await assessed(db);
    db.rows.email_messages.push({...db.rows.email_messages[0],id:"new-reply",text_body:"Already received, thanks."});
    await expect(prepareWorkSuggestionsForApproval("u",task() as never,db as never)).rejects.toThrow("Source evidence changed");
  });
  it("blocks forged quotes even with a current fingerprint and mismatched task sources", async () => {
    const db=fixture(); await assessed(db);
    db.rows.work_suggestion_assessments[0].assessment.relevanceEvidence[0].quote="Please transfer money now.";
    await expect(prepareWorkSuggestionsForApproval("u",task() as never,db as never)).rejects.toThrow("Source evidence changed");
    await assessed(db);
    const tasks=task();tasks[0].task.sourceEmailMessageId="other";
    await expect(prepareWorkSuggestionsForApproval("u",tasks as never,db as never)).rejects.toThrow("Source evidence changed");
  });
});
