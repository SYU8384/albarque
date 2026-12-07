import { guardGeneratedEmailDrafts } from "./server/email-draft-quality";
import { describe, expect, it, vi, afterEach } from "vitest";
import captures from "./__fixtures__/japanese-email-malformed.json";
import { recoverReadOnlyEmailOutput } from "./email-output-recovery";
import { selectAgentRuntime } from "./agent-runtime";
import { initialWorkspace } from "./sample-workspace";
vi.mock("./server/llm-routing",()=>({
 LlmCallFailure:class extends Error {},
 runWithLlmRouting:async(options:{invoke:(selection:unknown)=>Promise<{value:unknown;valid:boolean}>})=>{
  const selection={modelRef:"minimax/MiniMax-M3.1-Flash",connection:{id:"connection",runtime_ref:"runtime",applied_version:1},model:{id:"model"},routeVersion:1};
  const result=await options.invoke(selection);if(!result.valid)throw new Error("invalid_output");return {value:result.value,selection};
 }
}));
afterEach(()=>vi.restoreAllMocks());
async function run(raw:string,mode:"chat"|"process_email_event"="chat"){
 vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(JSON.stringify({id:"synthetic-response",choices:[{message:{content:raw}}]}),{status:200,headers:{"content-type":"application/json"}}));
 const runtime=selectAgentRuntime({ALBARQUE_AGENT_RUNTIME:"openclaw",OPENCLAW_GATEWAY_URL:"https://gateway.example.test",OPENCLAW_GATEWAY_TOKEN:"test"});
 return runtime.run({mode,userMessage:"Draft only",workspaceSnapshot:initialWorkspace},{disableTools:true});
}
describe("captured malformed Japanese email response boundary",()=>{
 it.each(captures)("recovers the complete read-only draft from $name without another inference",async capture=>{
  const result=await run(capture.raw);
  expect(result.error).toBeUndefined();
  expect(result.runtimeMetadata).toMatchObject({formatRecovered:true});
  expect(result.reply).toContain(capture.draft);
  expect(result.proposedMutations).toEqual([]);expect(result.memoryWrites).toEqual([]);
  expect(result.emailDraftReview?.needsReview).toBe(true);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
 });
});

describe("malformed output recovery authority boundary",()=>{
 it.each([
  captures[0].raw.replace('"proposedMutations": []','"proposedMutations": [{"kind":"create_note","bodyMd":"unauthorized"}]'),
  captures[0].raw.replace('"citations": []','"citations": [{"title":"unknown"}]'),
  captures[0].raw.replace('"citations": []','"memoryWrites": [], "citations": []'),
  captures[0].raw.replace('"citations": []','"setupRequired": true, "citations": []'),
  captures[0].raw.replace('"citations": []','"error": "bad", "citations": []'),
  captures[0].raw+"\n"+captures[1].raw,
  captures[0].raw.slice(0,-1),
  captures[0].raw.replace("```email", "```text"),
  captures[0].raw.replace("Subject:", "No subject:"),
 ])("rejects writes, unknown fields, competing envelopes and incomplete email output",raw=>{
  expect(recoverReadOnlyEmailOutput(raw)).toBeUndefined();
 });
 it("does not apply chat recovery to another workflow",async()=>{
  expect((await run(captures[0].raw,"process_email_event")).error).toBe("invalid_output");
 });
 it("keeps model-authored recovery metadata untrusted on a valid response",async()=>{
  const raw=JSON.stringify({reply:"Ordinary reply",citations:[],proposedMutations:[],runtimeMetadata:{formatRecovered:true}});
  expect((await run(raw)).runtimeMetadata?.formatRecovered).toBeUndefined();
 });
 it("rejects unknown escapes, control characters and broken unicode without throwing",()=>{
  for(const extra of [String.raw`\q`,String.raw`\u0000`,String.raw`\ud800`]) expect(recoverReadOnlyEmailOutput(captures[0].raw.replace("Subject:",extra+"Subject:"))).toBeUndefined();
  expect(()=>recoverReadOnlyEmailOutput(captures[0].raw.replace('Draft Morita','Draft\tMorita'))).not.toThrow();
 });
 it("preserves literal quotes, backslashes, complete paragraphs and signatures in recovered body",()=>{
  const draft=captures[0].draft.replace("森田先生","森田先生").replace("いつも",'"引用" C:\\example いつも');
  const raw=JSON.stringify({reply:"```email\n"+draft+"\n```",citations:[],proposedMutations:[]}).replace('"reply":"','"reply":"Unescaped "intro"\\n');
  expect(recoverReadOnlyEmailOutput(raw)?.reply).toContain(draft);
 });
});

it("passes the recovered complete body to the independent reviewer with an explicit format warning",async()=>{
 const recovered=await run(captures[0].raw);
 const review=vi.fn().mockResolvedValue({reply:JSON.stringify({drafts:[{verified:true,edits:[],uncertainties:[]}]}),citations:[],proposedMutations:[]});
 const checked=await guardGeneratedEmailDrafts(recovered,{mode:"chat",userMessage:"The cap and contract are unconfirmed. Do not send. Return only the full email draft. No commentary."},review,120000);
 expect(review.mock.calls[0][0]).toEqual([captures[0].draft]);
 expect(checked.emailDraftCheck).toMatchObject({status:"completed",reviewedDrafts:1});
 expect(checked.runtimeMetadata?.formatRecovered).toBe(true);
 expect(checked.emailDraftReview?.needsReview).toBe(true);
 expect(checked.reply).toContain("Draft formatting was recovered");
 expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});