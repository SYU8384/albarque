import { expect, it } from "vitest";
import { buildEmailWorkEvidencePacket, buildEmailWorkPrompt, EMAIL_WORK_PROMPT_BYTES, hasEmailWorkEvidence } from "./email-work-prompt";
it("grounds recipient/header evidence and short Japanese quotes without accepting invented text",()=>{
 const sources=[{sender:"Professor <prof@example.test>",recipients:["owner@example.test"],subject:"Meeting",text_body:"明日の9時\r\nリンクは直前に送ります。"}];
 expect(hasEmailWorkEvidence("prof@example.test",sources)).toBe(true);
 expect(hasEmailWorkEvidence("owner@example.test",sources)).toBe(true);
 expect(hasEmailWorkEvidence("明日の9時\nリンクは直前に送ります。",sources)).toBe(true);
 expect(hasEmailWorkEvidence("明日の9時",sources)).toBe(true);
 expect(hasEmailWorkEvidence("Ends at 10 PM",sources)).toBe(false);
});
it("bounds Japanese evidence and large linked workspaces without invalid JSON or losing IDs", () => {
  const prompt = buildEmailWorkPrompt({instructions:"Preserve action IDs", sources:[{id:"source-a",text_body:"日本語の案内".repeat(25000)},{id:"old",text_body:"older".repeat(10000)}],categories:[],identity:["me@example.test"],linkedRecords:Array.from({length:100},()=>({title:"Project".repeat(1000)})),existingActions:[{id:"task-a"}]});
  expect(new TextEncoder().encode(prompt).byteLength).toBeLessThanOrEqual(EMAIL_WORK_PROMPT_BYTES);
  const body = JSON.parse(prompt.split("\n\n").at(-1)!);
  expect(body.sources[0].id).toBe("source-a");
  expect(body.existingActions).toEqual([{id:"task-a"}]);
  expect(body.omittedContext.length).toBeGreaterThan(0);
});
it("fails closed if required action metadata alone exceeds the budget", () => {
  expect(()=>buildEmailWorkPrompt({instructions:"x".repeat(40000),sources:[],categories:[],identity:[],linkedRecords:[],existingActions:[]})).toThrow("EMAIL_WORK_CONTEXT_TOO_LARGE");
});


it("returns only the evidence actually included in the bounded prompt",()=>{
 const packet=buildEmailWorkEvidencePacket({instructions:"Analyze",sources:[{id:"m",text_body:"x".repeat(50000)+"Secret omitted tail"},{id:"old",text_body:"Older omitted reply"}],categories:[],identity:[],linkedRecords:[],existingActions:[]});
 expect(packet.sources.map(s=>s.id)).toEqual(["m"]);
 expect(packet.sources[0].text_body).not.toContain("Secret omitted tail");
 expect(hasEmailWorkEvidence("Secret omitted tail",packet.sources)).toBe(false);
 expect(packet.prompt).not.toContain("Secret omitted tail");
});
