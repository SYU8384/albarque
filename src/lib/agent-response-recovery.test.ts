import { describe, expect, it } from "vitest";
import { isValidAgentWorkflowOutput, parseAgentResponse } from "./agent-policy";
import { guardGeneratedEmailDrafts } from "./server/email-draft-quality";
const capturedSyntheticResponse = "I'll produce the literal fixture draft exactly as specified, with no tools or writes.\n\n```json\n{\n  \"reply\": \"Display-only fixture below — nothing saved, sent, or drafted in your Inbox.\\n\\n```email\\nSubject: Literal repair fixture\\nTo: review@example.invalid\\n\\n森田先生\\n\\nご署名(orBabylon)が必要かどうか、ご確認をお願いいたします。\\n\\nよろしくお願いいたします。\\n\\nTest User\\n```\\n\\nNotes on the literal check:\\n- Four body paragraphs, separated by blank lines, in the order requested.\\n- The parenthetical token `(orBabylon)` is preserved verbatim in paragraph two, as asked.\\n- Subject and To are included because you specified them; no Cc was given, so none is shown.\\n- Signature block is `Test User` only, exactly as requested.\\n- This is a display fixture only: no search, no tools, no Inbox draft, no send.\\n\\nIf you'd like a version with the token normalized to a natural Japanese phrase, say so and I'll show it as a separate draft.\",\n  \"citations\": [],\n  \"proposedMutations\": [],\n  \"conversationTitle\": \"Literal repair fixture draft\"\n}\n```\n\nWait — that contains nested code fences inside a JSON string, which will break the outer fence. Let me produce the final JSON properly, escaping the inner fence.\n\n```json\n{\n  \"reply\": \"Display-only fixture below — nothing saved, sent, or drafted in your Inbox.\\n\\n```email\\nSubject: Literal repair fixture\\nTo: review@example.invalid\\n\\n森田先生\\n\\nご署名(orBabylon)が必要かどうか、ご確認をお願いいたします。\\n\\nよろしくお願いいたします。\\n\\nTest User\\n```\\n\\nNotes on the literal check:\\n- Four body paragraphs, separated by blank lines, in the order you specified.\\n- The parenthetical token `(orBabylon)` is preserved verbatim in paragraph two, as asked.\\n- Subject and To are shown because you gave them; no Cc was specified, so none appears.\\n- Signature is `Test User` only.\\n- Nothing was searched, no tools were used, and no Inbox draft was created or sent.\\n\\nIf you would rather see the token normalized into natural Japanese, tell me and I will show that as a separate draft.\",\n  \"citations\": [],\n  \"proposedMutations\": [],\n  \"conversationTitle\": \"Literal repair fixture draft\"\n}\n```";
const envelope=(reply:string)=>JSON.stringify({reply,citations:[],proposedMutations:[]});
describe("model self-correction response recovery",()=>{
 it("recovers the exact final response from the synthetic request that returned HTTP 503",()=>{
  expect(isValidAgentWorkflowOutput("chat",capturedSyntheticResponse)).toBe(true);
  const value=parseAgentResponse(capturedSyntheticResponse);
  expect(value.reply).toContain("Literal repair fixture");
  expect(value.reply).toContain("in the order you specified");
  expect(value.reply).toContain("ご署名(orBabylon)");
  expect(value.reply).not.toContain("Wait —");
  expect(value.proposedMutations).toEqual([]);
 });
 it("feeds the recovered synthetic response into automatic text repair with its signature intact",async()=>{
  const original=parseAgentResponse(capturedSyntheticResponse);let attempts=0;
  const result=await guardGeneratedEmailDrafts(original,{mode:"chat",userMessage:"Draft a polite question about whether signature is needed."},async drafts=>{attempts++;return {reply:JSON.stringify({drafts:drafts.map(text=>({verified:true,uncertainties:[],edits:[{kind:"language",before:text,after:text.replace("(orBabylon)","")}]}))}),citations:[],proposedMutations:[]};},60000);
  expect(attempts).toBe(1);expect(result.reply).not.toContain("ご署名(orBabylon)");expect(result.reply).toContain("ご署名が必要かどうか");expect(result.reply).toContain("\n\nTest User\n```");expect(result.reply).toContain("Draft text was corrected against the supplied sources");
 });
 it("selects the final complete envelope without merging earlier mutations",()=>{
  const earlier=JSON.stringify({reply:"Superseded",citations:[],proposedMutations:[{kind:"untrusted"}]});
  const text=earlier+"\nCorrection:\n"+envelope("Final answer");
  expect(isValidAgentWorkflowOutput("chat",text)).toBe(true);
  expect(parseAgentResponse(text)).toMatchObject({reply:"Final answer",proposedMutations:[]});
 });
 it("handles braces, escaped quotes and backslashes inside a reply string",()=>{
  const final='A JSON example: {"name":"value"}; path C:\\example; literal } and {.';
  const text="```json\n"+envelope("Old")+"\n```\nCorrected:\n```json\n"+envelope(final)+"\n```";
  expect(isValidAgentWorkflowOutput("chat",text)).toBe(true);expect(parseAgentResponse(text).reply).toBe(final);
 });
 it.each([envelope("Old")+'\nFinal:\n{"reply":"unfinished',envelope("Old")+'\nFinal:\n{"reply":invalid}',envelope("Old")+'\nFinal:\n{"reply":"Missing contract fields"}'])("does not accept a stale first response when the final response is incomplete or invalid",text=>{
  expect(isValidAgentWorkflowOutput("chat",text)).toBe(false);
 });
 it.each(["["+envelope("Array member")+"]","["+envelope("Unfinished array member")])("rejects a final array container instead of treating its child as a top-level response",tail=>{
  expect(isValidAgentWorkflowOutput("chat",envelope("Old")+"\nFinal:\n"+tail)).toBe(false);
 });
 it("keeps other workflow contracts fail closed",()=>{
  expect(isValidAgentWorkflowOutput("triage_email_event",envelope("Old")+"\n"+envelope("Still not triage"))).toBe(false);
 });
});