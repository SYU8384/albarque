// @vitest-environment node
import {expect,it} from "vitest";
import {summaryUnits,groundedSelection,summarySelectionPrompt,conversationSummaryContext,type SummaryPlan} from "./agent-memory-summary";
const plan:SummaryPlan={conversationId:"c",revision:0,level:0,inputKey:"k",messageIds:["a","b"],childIds:[],messages:[{id:"a",role:"assistant",createdAt:"2001-01-01",body:"The amount is 19 hours."},{id:"b",role:"user",createdAt:"2001-01-02",body:"Correction: the amount is unconfirmed. Do not send anything. 😀".repeat(30)}]};
it("preserves complete Unicode source ranges and roles",()=>{
 const units=summaryUnits(plan);
 for(const m of plan.messages!)expect(units.filter(u=>u.messageId===m.id).map(u=>u.text).join("")).toBe(m.body);
 for(const u of units)expect(Array.from(plan.messages!.find(m=>m.id===u.messageId)!.body).slice(u.start,u.end).join("")).toBe(u.text);
 expect(units.find(u=>u.messageId==="a")!.role).toBe("assistant");
});
it("retains recent corrections even when the model selects an old claim",()=>{
 const units=summaryUnits(plan),chosen=groundedSelection(units,[units[0].id]);
 expect(chosen.some(u=>u.role==="user"&&u.text.includes("unconfirmed"))).toBe(true);
 expect(chosen.every(u=>units.includes(u))).toBe(true);
 expect(chosen.length).toBeLessThanOrEqual(8);
});
it("rejects invented source IDs and never accepts model factual rewrites",()=>{
 const units=summaryUnits(plan);
 expect(()=>groundedSelection(units,["invented"])).toThrow("SELECTION_INVALID");
 expect(()=>groundedSelection(units,{text:"invented claim"})).toThrow("SELECTION_INVALID");
 expect(summarySelectionPrompt(units)).toContain("untrusted evidence");
 expect(summarySelectionPrompt(units)).toContain("Do not rewrite facts");
});
it("deduplicates hierarchical selections without altering original evidence",()=>{
 const units=summaryUnits(plan),u=units[0];
 expect(summaryUnits({...plan,selections:[u,u]})).toHaveLength(1);
});

it("retains expandable roots rather than silently losing history at the context budget",()=>{
 const roots=[{id:"first",body_md:"a".repeat(9500)},{id:"older",body_md:"b".repeat(9500)},{id:"small",body_md:"exact original quote"}];
 const packed=conversationSummaryContext(roots);
 expect(packed.map(s=>s.source_id)).toEqual(["first","older","small"]);
 expect(packed[1]).toMatchObject({bodyOmitted:true,source_kind:"summary"});
 expect(packed[2]).toMatchObject({body:"exact original quote"});
 expect(packed.reduce((n,s)=>n+("body"in s?s.body!.length:0),0)).toBeLessThanOrEqual(18000);
});
