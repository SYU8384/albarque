import {expect,it} from "vitest";
import {sourceExcerpts,resolveAssessmentExcerpts,promptSourcesWithExcerpts} from "./updates-assessment-evidence";
import {parseProactiveAssessment,normalizeProactiveEvidence,type ProactiveSource} from "./proactive-email-policy";
const source:ProactiveSource={id:"primary",sender:"Security",subject:"Password deadline",text_body:"１０月２９日１２：００までに変更してください。 The exact installed version is unknown.",received_at:"2026-10-28"};
const assessment={decision:"surface",reason:"Required security action",confidence:.97,personallyDirected:true,kind:"attention",replyAppropriate:false,resolved:false,topic:"security",summary:"A password reset is required.",significance:"A stated deadline applies.",nextStep:"Use the official account page.",developmentKey:"reset",evidence:[{messageId:"primary",quoteId:"q0"}]};
it("resolves numbered excerpts to exact source characters before normal evidence validation",()=>{
 const resolved=resolveAssessmentExcerpts(JSON.stringify({...assessment,confirmedFacts:[{text:"A deadline is stated.",evidence:assessment.evidence}]}),[source])!;
 const value=JSON.parse(resolved);
 expect(value.evidence[0]).toEqual({messageId:"primary",quote:normalizeProactiveEvidence(source.subject+"\n"+source.text_body)});
 expect(value.confirmedFacts[0].evidence).toEqual(value.evidence);
 expect(parseProactiveAssessment(resolved,[source])?.decision).toBe("surface");
 expect(value.evidence[0].quote).toContain("１０月２９日１２：００");
});
it.each([{messageId:"foreign",quoteId:"q0"},{messageId:"primary",quoteId:"q99"},{messageId:"primary",quoteId:"q0",quote:"An invented quote"}])("rejects foreign, invented and conflicting excerpt references %j",ref=>{
 expect(resolveAssessmentExcerpts(JSON.stringify({...assessment,evidence:[ref]}),[source])).toBeUndefined();
});
it("does not repair a model's altered literal quote",()=>{
 const reply=JSON.stringify({...assessment,evidence:[{messageId:"primary",quote:"10月29日12:00までに変更してください。"}]});
 expect(parseProactiveAssessment(resolveAssessmentExcerpts(reply,[source])!,[source])).toBeUndefined();
});
it("retains legacy exact quotes and skip decisions",()=>{
 const reply=JSON.stringify({...assessment,evidence:[{messageId:"primary",quote:"The exact installed version is unknown."}]});
 expect(parseProactiveAssessment(resolveAssessmentExcerpts(reply,[source])!,[source])?.decision).toBe("surface");
 expect(resolveAssessmentExcerpts('{"decision":"skip","reason":"No new development"}',[source])).toBe('{"decision":"skip","reason":"No new development"}');
});
it("renders one copy of the source text with stable local excerpt IDs",()=>{
 const rendered=promptSourcesWithExcerpts([source])[0];
 expect(rendered).not.toHaveProperty("text_body");
 expect(rendered.excerpts).toEqual(sourceExcerpts(source));
 expect(rendered.excerpts.every(e=>e.text.length>=8&&normalizeProactiveEvidence(source.subject+"\n"+source.text_body).includes(e.text))).toBe(true);
});
it("keeps every bounded source character available without splitting Latin words",()=>{
 const long={...source,text_body:"A supported source sentence. ".repeat(100)};
 const excerpts=sourceExcerpts(long);
 expect(excerpts.map(e=>e.text).join(" ")).toBe(normalizeProactiveEvidence(long.subject+"\n"+long.text_body));
 expect(excerpts.every(e=>e.text.length>=8&&e.text.length<=327)).toBe(true);
});

it("never inserts whitespace when a short final fragment adjoins a Latin token",()=>{
 const edge={...source,subject:"",text_body:"x".repeat(325)};
 expect(sourceExcerpts(edge)).toEqual([{quoteId:"q0",text:edge.text_body}]);
});
