import { matchesUpdateOutputLanguage, matchesUpdateProseLanguage, normalizeDatedUpdateProse, updatesLanguageName } from "./updates-policy";
import { describe, expect, it } from "vitest";
import { updatesCandidatePriority, defaultUpdatesPreferences as defaults, parseUpdatesPreferences, updatesOutputLanguage, quietUntil, relevantUpdatePassages, numberUpdateSources, parseUpdateFinding } from "./updates-policy";
describe("Updates preferences", () => {
  it("defaults to product language and validates persisted settings", () => {
    expect(parseUpdatesPreferences({})).toEqual(defaults);
    for (const input of [{ language: "bad_" }, { sources: ["foreign"] }, { quietEnd: "24:00" }, { urgentBypass: "yes" }, { sources: ["email", "email"] }, { injected: true }, { constructor: "invalid" }, { toString: "invalid" }]) expect(parseUpdatesPreferences(input)).toBeUndefined();
  });
  it("uses selected language and handles mixed-source groups", () => {
    expect(updatesOutputLanguage(defaults, "zh-CN", ["ja"])).toBe("zh-CN");
    expect(updatesOutputLanguage({...defaults,languageMode:"source"}, "en", ["ja","ja"])).toBe("ja");
    expect(updatesOutputLanguage({...defaults,languageMode:"source"}, "en", ["ja","en"])).toBe("ja");
    expect(updatesOutputLanguage({...defaults,languageMode:"source"}, "en", ["zh","en"])).toBe("zh-CN");
    expect(updatesOutputLanguage({...defaults,languageMode:"designated",language:"fr"}, "en")).toBe("fr");
  });
  it("holds urgent notifications during quiet hours unless explicitly bypassed", () => {
    const now = new Date("2026-10-28T14:00:00Z");
    expect(quietUntil(defaults,"Asia/Tokyo",true,now).toISOString()).toBe("2026-10-28T23:00:00.000Z");
    expect(quietUntil({...defaults,urgentBypass:true},"Asia/Tokyo",true,now)).toEqual(now);
  });
  it("handles DST without adding fixed wall-clock hours", () => {
    expect(quietUntil(defaults,"America/New_York",false,new Date("2026-11-01T04:30:00Z")).toISOString()).toBe("2026-11-01T13:00:00.000Z");
  });
});
it("retains consequential late passages as exact source substrings", () => {
  const important = "Ticket collection: you must print tickets before arrival; onsite printing is unavailable.";
  const source = "Introduction\n" + "ordinary content ".repeat(800) + "\n" + important;
  const result = relevantUpdatePassages(source, 1800);
  expect(result).toContain(important);
  expect(result.length).toBeLessThanOrEqual(1800);
  for (const excerpt of result.split("\n[…]\n")) expect(source).toContain(excerpt);
});
it("resolves numbered evidence instead of trusting model-written quotes", () => {
  const sources = numberUpdateSources([{type:"email",id:"one",version:"v",title:"Ticket",body:"You must print your tickets before arrival.",links:[]}]);
  const finding = {decision:"surface",reason:"New requirement",summary:"Print your tickets.",significance:"Onsite printing is unavailable.",nextStep:"Print before arrival.",urgent:false,confidence:.95,evidence:[{source:0,excerpt:0}]};
  expect(parseUpdateFinding(JSON.stringify(finding),sources)).toEqual(finding);
  expect(parseUpdateFinding(JSON.stringify({...finding,evidence:[{source:0,excerpt:99}]}),sources)).toBeUndefined();
  expect(parseUpdateFinding(JSON.stringify({...finding,evidence:[{source:1,excerpt:0}]}),sources)).toBeUndefined();
});

it("rejects unsupported confidence rather than weakening evidence checks",()=>{
 const sources=numberUpdateSources([{type:"task",id:"t",version:"v",title:"Task",body:"Print the ticket today.",links:[]}]);
 for(const confidence of [.89,NaN,1.1])expect(parseUpdateFinding(JSON.stringify({decision:"surface",reason:"New",summary:"Print.",significance:"Needed.",nextStep:"Print.",urgent:true,confidence,evidence:[{source:0,excerpt:0}]}),sources)).toBeUndefined();
});

it("ranks practical deadline cues ahead of ordinary background candidates without approving a finding",()=>{
 expect(updatesCandidatePriority("Today is the last day to manage this delivery")).toBe(75);
 expect(updatesCandidatePriority("You must print tickets before arrival")).toBe(75);
 expect(updatesCandidatePriority("Receipt for your purchase")).toBe(0);
});

it("requires grounded facts when an update combines two conversations",()=>{
 const sources=numberUpdateSources([{type:"email",id:"a",version:"v",title:"Request",body:"What revised contract hours should I propose?",links:[]},{type:"email",id:"b",version:"v",title:"Progress",body:"Please tell me the progress of the adjustment.",links:[]}]);
 const finding={decision:"surface",reason:"Connected adjustment",summary:"A request and progress question need coordination.",significance:"The adjustment is still pending.",nextStep:"Agree the hours and send a progress update.",urgent:false,confidence:.95,evidence:[{source:0,excerpt:0},{source:1,excerpt:0}]};
 expect(parseUpdateFinding(JSON.stringify(finding),sources)).toBeUndefined();
 expect(parseUpdateFinding(JSON.stringify({...finding,confirmedFacts:[{text:"Both conversations concern the pending adjustment.",evidence:finding.evidence}]}),sources)).toBeDefined();
 expect(parseUpdateFinding(JSON.stringify({...finding,confirmedFacts:[{text:"Unverified",evidence:[{source:1,excerpt:99}]}]}),sources)).toBeUndefined();
});

it("requires separate owned usage context for connected automated service warnings",()=>{
 const sources=numberUpdateSources([{type:"email",id:"notice",version:"v",sender:"noreply@storage.example.invalid",title:"Storage full",body:"Your storage is full. Backups stopped.",links:[]},{type:"memory",id:"usage",version:"v",title:"Preferences",body:"I use this storage service for my backups.",links:[]}]);
 const finding={decision:"surface",reason:"Storage warning",summary:"Backups stopped",significance:"Protect files",nextStep:"Upgrade storage",urgent:true,confidence:.99,evidence:[{source:0,excerpt:0}]};
 expect(parseUpdateFinding(JSON.stringify(finding),sources)).toMatchObject({decision:"skip",reason:"service_relevance_unestablished"});
 expect(parseUpdateFinding(JSON.stringify({...finding,relevanceEvidence:[{source:1,excerpt:0}]}),sources)?.decision).toBe("surface");
 expect(parseUpdateFinding(JSON.stringify({...finding,relevanceEvidence:[{source:0,excerpt:0}]}),sources)).toBeUndefined();
});
it("requires localized text for Japanese and Chinese update publication", () => {
  expect(updatesLanguageName("ja-JP")).toBe("Japanese");
  expect(updatesLanguageName("zh-CN")).toBe("Simplified Chinese");
  expect(updatesLanguageName("zh-Hant")).toBe("Traditional Chinese");
  expect(matchesUpdateOutputLanguage("面談が金曜日の10時に変更されました。", "ja")).toBe(true);
  expect(matchesUpdateOutputLanguage("面试已改到周五上午十点。", "zh-CN")).toBe(true);
  expect(matchesUpdateOutputLanguage("The interview has moved.", "ja")).toBe(false);
  expect(matchesUpdateOutputLanguage("面談が金曜日の10時に変更されました。", "zh-CN")).toBe(false);
  const wrong = "大学ITヘルプデスク因未附学生证，拒绝了你的密码重发申请。请补齐学生证后重新申请，或者联系所属事务所代为申请。";
  expect(matchesUpdateOutputLanguage(wrong, "ja")).toBe(false);
  expect(matchesUpdateProseLanguage({summary:"学生証を添付して再申請できます。",significance:wrong,nextStep:""}, "ja")).toBe(false);
  expect(matchesUpdateProseLanguage({summary:"学生証を添付して再申請できます。",significance:"",nextStep:wrong}, "ja")).toBe(false);
  expect(matchesUpdateOutputLanguage("面談が金曜日の10時に変更されました。", "en")).toBe(false);
  expect(matchesUpdateOutputLanguage("面试已改到周五上午十点。", "en")).toBe(false);
  expect(matchesUpdateOutputLanguage("The interview was rescheduled to Friday at 10 AM.", "en")).toBe(true);
});


it("drops mistranslated weekday annotations from generated dates while preserving exact evidence", () => {
  const quote = "11月11日（日曜日）17:00";
  const result = normalizeDatedUpdateProse({
    summary: "発表が11月13日（月曜日）10:00に変更されました。",
    nextStep: "请在11月11日（星期日）17:00前回复。",
    confirmedFacts: [{ text: "締め切りは" + quote, evidence: [{ quote }] }],
  });
  expect(result.summary).toBe("発表が11月13日10:00に変更されました。");
  expect(result.nextStep).toBe("请在11月11日17:00前回复。");
  expect(result.confirmedFacts[0]).toEqual({ text: "締め切りは11月11日17:00", evidence: [{ quote }] });
});
