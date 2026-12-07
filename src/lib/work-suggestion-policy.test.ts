import { describe, expect, it } from "vitest";
import { DEFAULT_SUGGESTION_PREFERENCES as defaults, decideSuggestion, groundSuggestionAssessment, parseSuggestionAssessment } from "./work-suggestion-policy";
import { personalAssessment } from "./work-suggestion-fixture";
describe("evidence-based Work eligibility", () => {
  it.each([
    ["direct personal request", personalAssessment(), "for_you"],
    ["group assignment", personalAssessment({ emailType:"newsletter" }), "for_you"],
    ["personal automated obligation", personalAssessment({ basis:"account_obligation", emailType:"service_notice" }), "for_you"],
    ["user promise", personalAssessment({ basis:"user_commitment" }), "for_you"],
    ["request addressed to someone else", personalAssessment({ ownership:"someone_else" }), undefined],
    ["outgoing request to a colleague", personalAssessment({ ownership:"someone_else" }), undefined],
    ["historical quoted obligation now resolved", personalAssessment({ resolved:true }), undefined],
    ["relevant broadcast opportunity", personalAssessment({ ownership:"none", ownershipEvidence:[], basis:"optional_opportunity", destination:"consider", emailType:"invitation" }), "consider"],
    ["routine build notice without personal relevance", personalAssessment({ ownership:"none", basis:"notice", relevanceEvidence:[], emailType:"development_notification" }), undefined],
    ["generic invitation without relevance", personalAssessment({ relevanceEvidence:[], basis:"optional_opportunity" }), undefined],
    ["unknown ownership with supported relevance", personalAssessment({ ownership:"uncertain", ownershipEvidence:[] }), "consider"],
    ["old unresolved obligation", personalAssessment({ deadlineAt:"2000-01-01T00:00:00Z" }), "for_you"],
    ["expired optional opportunity", personalAssessment({ ownership:"none", basis:"optional_opportunity", deadlineAt:"2000-01-01T00:00:00Z" }), undefined],
    ["low confidence", personalAssessment({ confidence:0.69 }), undefined],
    ["valid no suggestion", personalAssessment({ destination:"none" }), undefined],
  ])("%s", (_name, assessment, expected) => expect(decideSuggestion(assessment,defaults,[],[]).destination).toBe(expected));
  it("does not infer behavior from category names, languages, or renames", () => {
    for (const name of ["GitHub","Hollin","Vercel","研发工作","請求書","Purple"]) {
      expect(decideSuggestion(personalAssessment(),defaults,[{id:"stable",name}],[]).destination).toBe("for_you");
    }
  });
  it("uses the strictest effective category preference", () => {
    const preferences = { globalMode:"balanced" as const, rules:[{scope:"category" as const,value:"b",mode:"off" as const}] };
    expect(decideSuggestion(personalAssessment(),preferences,[{id:"a",name:"A"},{id:"b",name:"Renamed"}],[])).toEqual({reason:"Suggestions off: Renamed"});
    expect(decideSuggestion(personalAssessment(),preferences,[{id:"a",name:"A"}],[]).destination).toBe("for_you");
  });
  it("category overrides replace defaults, while sender/type suppression always wins", () => {
    const p = {globalMode:"off" as const,rules:[{scope:"category" as const,value:"a",mode:"balanced" as const}]};
    expect(decideSuggestion(personalAssessment(),p,[{id:"a",name:"A"}],[]).destination).toBe("for_you");
    expect(decideSuggestion(personalAssessment(),{...p,rules:[...p.rules,{scope:"sender",value:"a@example.com",mode:"off"}]},[{id:"a",name:"A"}],["A <a@example.com>"]).destination).toBeUndefined();
    expect(decideSuggestion(personalAssessment(),{...defaults,rules:[{scope:"email_type",value:"personal_correspondence",mode:"off"}]},[],[]).destination).toBeUndefined();
  });
  it("personal-only excludes optional suggestions without excluding obligations", () => {
    expect(decideSuggestion(personalAssessment({ownership:"uncertain"}),{...defaults,globalMode:"personal_only"},[],[]).destination).toBeUndefined();
    expect(decideSuggestion(personalAssessment(),{...defaults,globalMode:"personal_only"},[],[]).destination).toBe("for_you");
  });
  it("rejects fabricated evidence and cross-source quotations", () => {
    const grounded = groundSuggestionAssessment(personalAssessment(),[{id:"other",text:"Alex, please send your report."}]);
    expect(decideSuggestion(grounded,defaults,[],[]).destination).toBeUndefined();
  });
  it("requires valid structured output and never turns missing analysis into an obligation", () => {
    expect(parseSuggestionAssessment({ownership:"user"})).toBeUndefined();
    expect(parseSuggestionAssessment({...personalAssessment(),confidence:NaN})).toBeUndefined();
    expect(decideSuggestion(undefined,defaults,[],[])).toEqual({reason:"Analysis pending"});
  });
  it("keeps civil dates without inventing a time and removes unsupported deadlines", () => {
    const parsed = parseSuggestionAssessment({ ...personalAssessment(), deadlineDate: "2026-10-15", deadlineEvidence: [{ messageId: "m", quote: "Applications close October 15." }] })!;
    const grounded = groundSuggestionAssessment(parsed, [{ id: "m", text: "Applications close October 15." }]);
    expect(grounded.deadlineDate).toBe("2026-10-15");
    expect(grounded.deadlineAt).toBeUndefined();
    expect(groundSuggestionAssessment(parsed, []).deadlineDate).toBeUndefined();
    expect(parseSuggestionAssessment({ ...personalAssessment(), deadlineDate: "2026-02-31" })).toBeUndefined();
  });

});

it("retains additive help metadata while accepting older assessments", () => {
  expect(parseSuggestionAssessment(personalAssessment())).toMatchObject({action:expect.any(String)});
  expect(parseSuggestionAssessment({...personalAssessment(),helpKind:"decide",explanation:"  We can weigh the requirements.  "})).toMatchObject({helpKind:"decide",explanation:"We can weigh the requirements."});
  expect(parseSuggestionAssessment({...personalAssessment(),helpKind:"send_automatically"})?.helpKind).toBeUndefined();
});


it("bounds missing inputs and rejects empty or trivial evidence",()=>{
 const parsed=parseSuggestionAssessment({...personalAssessment(),missingInformation:["  Confirm recipient  ",null,"",...Array(20).fill("x".repeat(1000))]})!;
 expect(parsed.missingInformation).toHaveLength(6);
 expect(parsed.missingInformation?.[0]).toBe("Confirm recipient");
 expect(parsed.missingInformation?.[1]).toHaveLength(500);
 const grounded=groundSuggestionAssessment(personalAssessment({relevanceEvidence:[{messageId:"m",quote:""},{messageId:"m",quote:"a"}]}),[{id:"m",text:"a report"}]);
 expect(grounded.relevanceEvidence).toEqual([]);
});
