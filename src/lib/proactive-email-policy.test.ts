import { describe, expect, it } from "vitest";
import { parseProactiveAssessment, proactiveExclusion, proactiveText, selectProactiveContext, type ProactiveSource } from "./proactive-email-policy";
const source = (text: string, subject = "Personal message"): ProactiveSource => ({ id: "owned", sender: "person@example.org", subject, text_body: text, received_at: "2026-10-13T00:00:00Z", direction: "incoming" });
describe("Updates candidate policy", () => {
  it.each([
    "You have been shortlisted for an interview on November 12. Please confirm receipt.",
    "Your personal RSVP deadline is October 14 at 9 AM. Confirm your participation.",
    "Please urgently verify our research tables and sample count.",
    "Your application decision: you have been accepted. No action is required.",
    "Congratulations, you have been promoted to professor.",
    "I have some difficult personal news about our family.",
    "面接のご案内です。11月12日、受領確認をお願いします。",
    "请核对研究的图表和样本数，这是加急请求。",
  ])("retains a possible consequential personal development: %s", text => expect(proactiveExclusion(source(text))).toBeUndefined());
  it.each([
    "Your order has shipped and is out for delivery.",
    "An urgent promotion with a limited-time offer!",
    "Your verification code is 123456.",
    "Thanks, sounds good. See you there.",
  ])("rejects routine or commercial mail: %s", text => expect(proactiveExclusion(source(text))).toBeTruthy());
  it("ignores quoted requests", () => {
    const s = source("Thanks.\n\nOn Tue, Person wrote:\n> Please urgently review our research.");
    expect(proactiveText(s)).not.toContain("urgently");
    expect(proactiveExclusion(s)).toBeTruthy();
  });
});
describe("Updates evidence validation", () => {
  const s = source("You have been shortlisted for an interview. Please confirm receipt.");
  const assessment = { decision: "surface", reason: "Personal result", confidence: 0.95, personallyDirected: true, resolved: false, summary: "Interview invitation", significance: "Your application progressed", nextStep: "Confirm receipt", developmentKey: "interview invitation", evidence: [{ messageId: "owned", quote: "You have been shortlisted for an interview." }] };
  const parse = (patch = {}) => parseProactiveAssessment(JSON.stringify({ ...assessment, ...patch }), [s], new Date("2026-10-13"));
  it("validates the optional security topic without relaxing evidence requirements", () => { expect(parse({ topic: "security" })?.topic).toBe("security"); expect(parse({ topic: "other" })).toBeUndefined(); expect(parse({ topic: "security", evidence: [] })).toBeUndefined(); });
  it("accepts owned exact evidence", () => expect(parse()?.decision).toBe("surface"));
  it.each([{ confidence: 0.7 }, { personallyDirected: false }, { resolved: true }, { confidence: 2 }, { evidence: [{ messageId: "another-user", quote: "You have been shortlisted for an interview." }] }, { evidence: [{ messageId: "owned", quote: "Invented evidence" }] }, { deadlineAt: "2026-10-12", deadlineQuote: "Please confirm receipt." }, { deadlineAt: "2026-11-12" }])("rejects unsafe assessment %j", patch => expect(parse(patch)).toBeUndefined());
  it("accepts explicit skip", () => expect(parseProactiveAssessment('{"decision":"skip","reason":"generic broadcast"}', [s])).toEqual({ decision: "skip", reason: "generic broadcast" }));
  it("rejects malformed replies", () => expect(parseProactiveAssessment("not JSON", [s])).toBeUndefined());
});
import { proactiveBody } from "./proactive-email-policy";
it("keeps the visible note to summary and next step instead of repeating rationale", () => {
 expect(proactiveBody({ decision: "surface", reason: "personal", summary: "Reduce TA hours to stay within the weekly limit.", significance: "Detailed administrative explanation", nextStep: "Agree hours with your supervisor and reply to the office." })).toBe("Reduce TA hours to stay within the weekly limit.\n\nAgree hours with your supervisor and reply to the office.");
});

describe("contextual opportunities and personal institutional requests", () => {
  const context = [{ id: "affiliation", body: "I am a graduate student and teaching assistant at Hollin University." }];
  const workshop = source("Today October 14: Hollin urban economy faculty workshop. Graduate students are welcome.", "Faculty workshop");
  const a = { decision: "surface", reason: "Relevant event", confidence: .95, personallyDirected: false, resolved: false, kind: "opportunity", replyAppropriate: false, summary: "Hollin has a workshop today.", significance: "Open to graduate students at your university.", nextStep: "In case you would like to join, check the program.", developmentKey: "hollin workshop 2026-10-14", evidence: [{ messageId: "owned", quote: "Graduate students are welcome." }], relevanceEvidence: [{ contextId: "affiliation", quote: "teaching assistant at Hollin University" }] };
  const parse = (patch = {}) => parseProactiveAssessment(JSON.stringify({ ...a, ...patch }), [workshop], new Date("2026-10-14T00:00:00Z"), context);
  it("allows automated and bulk messages to reach assessment", () => {
    for (const sender of ["system@lms.hollin.jp", "notifications@hollin.jp", "seminar-office@list.hollin.jp"]) expect(proactiveExclusion({ ...workshop, sender })).toBeUndefined();
  });
  it("validates optional relevance without inventing personal direction", () => expect(parse()?.kind).toBe("opportunity"));
  it.each([{ relevanceEvidence: [] }, { relevanceEvidence: [{ contextId: "someone-else", quote: context[0].body }] }, { relevanceEvidence: [{ contextId: "affiliation", quote: "Invented affiliation evidence" }] }, { resolved: true }, { eventAt: "2026-10-13T10:00:00Z", eventQuote: "Graduate students are welcome." }, { deadlineAt: "2026-10-13T10:00:00Z", deadlineQuote: "Graduate students are welcome." }, { summary: "a".repeat(801) }])("rejects unsupported or obsolete opportunities %j", patch => expect(parse(patch)).toBeUndefined());
  it.each(["林さん、可能なら自署でサインして私に戻してください。", "MA Shihaoから新しいメッセージ：授業について質問があります。返信をお願いします。"])("accepts direct TA/student request %s", text => {
    const s = source(text);
    expect(parseProactiveAssessment(JSON.stringify({ ...a, kind: "attention", personallyDirected: true, replyAppropriate: true, evidence: [{ messageId: s.id, quote: text }], relevanceEvidence: undefined }), [s])?.kind).toBe("attention");
  });
});

it("retrieves matching affiliation beyond the first four memories and ignores inactive records", () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, status: "active", section: "preferences", topicTitle: "Other", bodyMd: "Unrelated preferences." }));
  entries.push({ id: "hollin", status: "active", section: "user_profile", topicTitle: "Affiliation", bodyMd: "I teach at Hollin University." }, { id: "old", status: "archived", section: "user_profile", topicTitle: "Old", bodyMd: "Hollin" });
  expect(selectProactiveContext(entries, [source("Hollin workshop")]).map(c => c.id)).toEqual(["hollin"]);
});

it("accepts a consequential service development with exact active context instead of personal direction", () => {
 const s = source("Image storage has ended. Download saved images before April 15, 2027; remaining data will be deleted.", "Photo storage shutdown");
 const context = [{ id: "service", body: "I keep my photography archive in this image storage service." }];
 const a = { decision: "surface", reason: "Protect an existing archive", confidence: .95, personallyDirected: false, resolved: false, kind: "development", replyAppropriate: false, summary: "Your photo storage service has closed.", significance: "Saved photos need exporting before deletion.", nextStep: "If you still have photos there, download them using a computer.", developmentKey: "photo storage shutdown", evidence: [{ messageId: s.id, quote: "Download saved images before April 15, 2027; remaining data will be deleted." }], relevanceEvidence: [{ contextId: "service", quote: context[0].body }] };
 expect(parseProactiveAssessment(JSON.stringify(a), [s], new Date("2026-10-17"), context)?.kind).toBe("development");
 for (const patch of [{ relevanceEvidence: [] }, { relevanceEvidence: undefined }, { relevanceEvidence: [{ contextId: "foreign", quote: context[0].body }] }, { relevanceEvidence: [{ contextId: "service", quote: "Invented service usage" }] }, { kind: "attention" }]) {
  expect(parseProactiveAssessment(JSON.stringify({ ...a, ...patch }), [s], new Date("2026-10-17"), context)).toBeUndefined();
 }
});

it("accepts a Japanese quote differing only at a soft line wrap", () => {
 const source = { id: "ta", sender: "office@example.com", subject: "TA confirmation", received_at: "2026-10-15", text_body: "科目名が異なっておりましたので、 念のため赤字で訂正いたします。" };
 const answer = { decision: "surface", reason: "A supported correction", confidence: .95, personallyDirected: true, kind: "development", replyAppropriate: false, resolved: false, summary: "Course name corrected", significance: "Administrative correction", nextStep: "No action needed", developmentKey: "correction", evidence: [{ messageId: "ta", quote: "科目名が異なっておりましたので、念のため赤字で訂正いたします。" }] };
 expect(parseProactiveAssessment(JSON.stringify(answer), [source])).toBeDefined();
 expect(parseProactiveAssessment(JSON.stringify({...answer,evidence:[{messageId:"ta",quote:"科    目"}]}), [source])).toBeUndefined();
 expect(parseProactiveAssessment(JSON.stringify({...answer,evidence:[{messageId:"ta",quote:"科目名が異なっておりましたので、勤務時間を変更してください。"}]}), [source])).toBeUndefined();
});

describe("routine account confirmation publication guard", () => {
  const confirmation = (body: string) => source(body, "Microsoft account security");
  const reply = (s: ProactiveSource) => JSON.stringify({ decision: "surface", reason: "Account update", confidence: .99, personallyDirected: true, resolved: false, summary: "Account changed", significance: "Account notice", nextStep: "Review activity", developmentKey: "account", evidence: [{ messageId: s.id, quote: s.text_body }] });
  it.each([
    "Microsoft flagged that a Microsoft account (old name 123456789) was renamed to renamed@example.com. If you did not initiate the rename, reset the password.",
    "Your Microsoft account was renamed. If this wasn't you, reset your password.",
    "A passkey was recently added to your Microsoft account. If you didn't do this, review recent activity.",
    "Your password was changed. Please review recent activity to confirm this was you. If this wasn\'t you, reset your password.",
    "Your password was changed. If this wasn't you, your account may be compromised.",
    "Your account name was changed. If this wasn't you, report suspicious activity.",
    "パスワードが変更されました。もし心当たりがない場合は確認してください。",
    "密码已更改。如果这不是你，请检查可疑登录。",
  ])("skips confirmation even if the model surfaces it: %s", text => {
    const s = confirmation(text);
    expect(proactiveExclusion(s)).toBe("routine_account_confirmation");
    expect(parseProactiveAssessment(reply(s), [s])).toEqual({ decision: "skip", reason: "routine_account_confirmation" });
  });
  it.each([
    "Your password was changed. Your account is compromised; if this wasn\'t you, recover access.",
    "Your password was changed. We detected suspicious activity on your account. Secure it now.",
    "A passkey was added. Your account has been compromised.",
    "Your password was changed. Your account is locked. Recover access now.",
    "Your account name was changed. Your files will be deleted tomorrow. Export them today.",
    "Unusual sign-in activity detected. Review recent activity.",
    "Your account is locked.",
    "Your account was renamed. Please reply to confirm tomorrow\'s interview appointment.",
    "Your password was changed. You must submit the research form by tomorrow.",
    "パスワードが変更されました。不審なアクセスを検出しました。",
    "密码已更改。检测到可疑登录。",
  ])("keeps explicit serious warnings eligible: %s", text => {
    const s = confirmation(text);
    expect(proactiveExclusion(s)).toBeUndefined();
    expect(parseProactiveAssessment(reply(s), [s])?.decision).toBe("surface");
  });
  it("does not change sent-email review assessments", () => {
    const s = { ...confirmation("Your password was changed. If this wasn't you, recover access."), direction: "outgoing" };
    expect(parseProactiveAssessment(reply(s), [s])?.decision).toBe("surface");
  });
  it("does not mute a sender or treat quoted history as a new confirmation", () => {
    expect(proactiveExclusion({ ...source("Please confirm your interview appointment."), sender: "Microsoft <no-reply@account.microsoft.com>" })).toBeUndefined();
    expect(proactiveExclusion(source("The account password was changed. Please confirm the research server is working."))).toBeUndefined();
    expect(proactiveExclusion(source("Please check the research tables.\n\nOn Tue, Microsoft wrote:\n> Your password was changed."))).toBeUndefined();
  });
});

describe("thoughtful source-linked updates", () => {
 const text = "The manuscript and checklist are attached. Check whether 7,747 versus 5,724 months cover different roles, and why organizational/policy is 1,433 versus 1,249 departments. These are questions about definitions and scope, not confirmed data errors.";
 const a = {decision:"surface",reason:"Two requested checks",confidence:.95,personallyDirected:true,resolved:false,kind:"attention",replyAppropriate:true,summary:"Prof. Hale returned the manuscript and checklist. The two checks concern whether 7,747 versus 5,724 months cover different roles, and why the organizational/policy count is 1,433 versus 1,249 for departments. These are questions about definitions and scope, not confirmed data errors.",nextStep:"Check those two against the source data before polishing the wording.",significance:"The source identifies unresolved scope questions.",developmentKey:"manuscript scope checks",evidence:[{messageId:"owned",quote:"These are questions about definitions and scope, not confirmed data errors."}],sourceReferences:[{messageId:"owned",label:"His email"}]};
 const parse = (patch = {}, sources = [source(text)]) => parseProactiveAssessment(JSON.stringify({...a,...patch}),sources);
 it("accepts useful context beyond the old limits with a descriptive owned source",()=>{expect(a.summary.length).toBeGreaterThan(240);expect(parse()?.sourceReferences).toEqual(a.sourceReferences);});
 it("accepts exact new bounds",()=>expect(parse({summary:"a".repeat(800),nextStep:"b".repeat(400)})).toBeDefined());
 it.each([{summary:"a".repeat(801)},{nextStep:"b".repeat(401)},{sourceReferences:null},{sourceReferences:[null]},{sourceReferences:[{messageId:"foreign",label:"His email"}]},{sourceReferences:[{messageId:"owned",label:" "}]},{sourceReferences:[{messageId:"owned",label:"a".repeat(101)}]},{sourceReferences:[{messageId:"owned",label:"https://invented.test"}]}])("rejects invalid bounds or references %j",patch=>expect(parse(patch)).toBeUndefined());
 it("rejects a supplied source without evidence and deduplicates verified references",()=>{
   expect(parse({sourceReferences:[{messageId:"second",label:"Other email"}]},[source(text),{...source(text),id:"second"}])).toBeUndefined();
   expect(parse({sourceReferences:[...a.sourceReferences,...a.sourceReferences]})?.sourceReferences).toHaveLength(1);
 });
 it("keeps old assessments compatible",()=>expect(parse({sourceReferences:undefined})).toBeDefined());
 it.each([
   {text:"If you are going to the ICC Tea Party, bring your student ID and this entry email. Check-in starts at 17:15 at Garden Hall, Building 25, first floor.",summary:"The ICC Tea Party entry email lists 17:15 check-in at Garden Hall, Building 25, first floor.",nextStep:"If you are going, bring your student ID and show the entry email."},
   {text:"A suspicious login accessed your account in September and viewed your name, address, phone/email, invoices and purchase history. This notice does not report payment-card exposure or financial loss.",summary:"More Contact reports that a suspicious login accessed personal and purchase information in September. The notice does not report payment-card exposure or financial loss.",nextStep:"If you have not already changed the password, use the service's login page to set a unique one."}
 ])("retains conditional advice and bounded claims: $nextStep",fixture=>{
   const result=parse({summary:fixture.summary,nextStep:fixture.nextStep,evidence:[{messageId:"owned",quote:fixture.text}],sourceReferences:[{messageId:"owned",label:"Source email"}]},[source(fixture.text)]);
   expect(result?.summary).toBe(fixture.summary);expect(result?.nextStep).toBe(fixture.nextStep);
 });
});


it("requires supported quotes when resolving a cross-thread situation",()=>{
 const mail={id:"accepted",sender:"Morita",subject:"RA hours adjustment",text_body:"The reduced contracted hours are accepted. No further action is needed.",received_at:"2026-10-21"};
 const resolved={decision:"skip",reason:"resolved",developmentKey:"ra-hours",evidence:[{messageId:"accepted",quote:"The reduced contracted hours are accepted."}]};
 expect(parseProactiveAssessment(JSON.stringify(resolved),[mail])).toMatchObject(resolved);
 expect(parseProactiveAssessment(JSON.stringify({...resolved,evidence:[{messageId:"accepted",quote:"A made up agreement"}]}),[mail])).toBeUndefined();
});


it("keeps RA facts source-linked and approximate hours explicitly unresolved",()=>{
 const sources=[{id:"offer",sender:"Ishida",subject:"RA offer",text_body:"I would like to offer you an RA position.",received_at:"2026-10-21"},{id:"hours",sender:"Hollin office",subject:"Hours limit",text_body:"Your current contracted hours leave no capacity.",received_at:"2026-10-20"},{id:"contract",sender:"Morita",subject:"Older agreement",text_body:"The RA contract is for 19 hours per week.",received_at:"2025-04-01"}];
 const evidence=sources.map(source=>({messageId:source.id,quote:source.text_body}));
 const assessment={decision:"surface",reason:"Related RA arrangements",confidence:.95,personallyDirected:true,resolved:false,kind:"attention",replyAppropriate:true,summary:"Ishida's offer may require a change to an existing RA arrangement.",significance:"The office reports no remaining contracted capacity.",nextStep:"Confirm current hours and discuss a possible adjustment with Morita.",developmentKey:"ra-hours",evidence,confirmedFacts:evidence.map(e=>({text:e.quote,evidence:[e]})),unresolvedFacts:["Whether the older 19-hour contract is still the current arrangement."]};
 const parsed=parseProactiveAssessment(JSON.stringify(assessment),sources);
 expect(parsed?.confirmedFacts).toHaveLength(3);expect(parsed?.sourceReferences).toHaveLength(3);expect(parsed?.unresolvedFacts).toEqual(assessment.unresolvedFacts);
 expect(parseProactiveAssessment(JSON.stringify({...assessment,confirmedFacts:[{text:"Invented agreement",evidence:[{messageId:"contract",quote:"Morita agreed to reduce the hours"}]}]}),sources)).toBeUndefined();
});

it("skips an automated storage warning without independent service-use evidence even at confidence .99", () => {
 const s=source("Dear User, your cloud storage is full. Device backups and photo uploads have stopped. Upgrade your storage plan or reduce usage.","Your storage plan is full");
 s.sender="Storage Team <noreply@storage.example.invalid>";
 const a={decision:"surface",reason:"Backups stopped",confidence:.99,personallyDirected:true,resolved:false,kind:"attention",replyAppropriate:false,summary:"Your backups stopped.",significance:"Protect your files.",nextStep:"Upgrade the plan.",developmentKey:"storage-full",evidence:[{messageId:s.id,quote:s.text_body}]};
 expect(parseProactiveAssessment(JSON.stringify(a),[s])).toMatchObject({decision:"skip",reason:"service_relevance_unestablished"});
 const context=[{id:"usage",body:"I actively use this cloud storage service for my device backups."}];
 expect(parseProactiveAssessment(JSON.stringify({...a,relevanceEvidence:[{contextId:"usage",quote:context[0].body}]}),[s],new Date(),context)?.decision).toBe("surface");
 const negative=[{id:"unused",body:"I do not use this cloud storage service."}];
 expect(parseProactiveAssessment(JSON.stringify({...a,relevanceEvidence:[{contextId:"unused",quote:negative[0].body}]}),[s],new Date(),negative)).toMatchObject({decision:"skip"});
 expect(parseProactiveAssessment(JSON.stringify({...a,relevanceEvidence:[{contextId:"unused",quote:"use this cloud storage service."}]}),[s],new Date(),negative)).toMatchObject({decision:"skip"});
});
it("keeps a personal preparation request eligible without service-use context",()=>{
 const s=source("Please prepare both lecture materials. We will discuss the data corrections tomorrow.","Tomorrow's lecture");
 const a={decision:"surface",reason:"Direct preparation request",confidence:.95,personallyDirected:true,resolved:false,summary:"Prepare both materials.",significance:"For tomorrow's lecture.",nextStep:"Prepare the materials and data questions.",developmentKey:"lecture-preparation",evidence:[{messageId:s.id,quote:s.text_body}]};
 expect(parseProactiveAssessment(JSON.stringify(a),[s])?.decision).toBe("surface");
});
it("keeps the newest incoming forwarded request and its original date as assessment evidence",()=>{
 const forwarded={id:"forwarded",sender:"Me <owner@example.com>",subject:"Fw: Review materials",received_at:"2026-11-02T03:00:00Z",direction:"incoming",text_body:"________________________________\nFrom: Professor <prof@example.com>\nSent: Sunday, November 1, 2026 9:09 PM\nTo: owner@example.com\nSubject: Review materials\n\nPlease prepare both documents for tomorrow.\n"};
 expect(proactiveText(forwarded)).toContain("Please prepare both documents for tomorrow.");
 expect(proactiveText(forwarded)).toContain("Sunday, November 1, 2026");
});
it("does not turn an ordinary quote-only reply or sent forward into a new incoming request",()=>{
 const quoted={id:"reply",sender:"owner@example.com",subject:"Re: Review",received_at:"2026-11-02",text_body:"On Sun, Nov 1, 2026, Professor <prof@example.com> wrote:\n> Please review the old document."};
 expect(proactiveText(quoted)).not.toContain("Please review");
 expect(proactiveText({...quoted,subject:"Fw: Review",direction:"outgoing"})).not.toContain("Please review");
});
it("retains the forwarder's resolution and excludes deeper quoted requests",()=>{
 const text="Already completed; no further action is needed.\n\nFrom: Coordinator <coordinator@example.com>\nSent: November 2, 2026 09:00\nTo: owner@example.com\nSubject: Approved\n\nThe revised copy is approved.\n\nOn Sun, Nov 1, 2026, Professor <prof@example.com> wrote:\n> Please correct the previous copy.";
 const body=proactiveText({id:"forwarded",sender:"owner@example.com",subject:"Fwd: Approved",received_at:"2026-11-02",direction:"incoming",text_body:text});
 expect(body).toContain("Already completed");expect(body).toContain("The revised copy is approved.");expect(body).not.toContain("Please correct the previous copy");
});
describe("authentication notices versus disposable credentials", () => {
  it.each([
    ["【ゆうID】ゆうIDを安全にご利用いただくための大切なお知らせ", "外部で漏えいしたID・パスワードを用いた不正ログインが判明しました。受信したお客さまの不正ログインは確認されておりません。10月20日から2段階認証が必須となり、認証コードの入力が必要です。設定をご確認ください。"],
    ["Security requirements are changing", "From November 10 all accounts must enable two-factor authentication. A verification code will be required when signing in. Review your security settings."],
    ["How verification codes work", "A verification code is required from 2026. Review the new policy."],
    ["Review the login incident", "Please investigate why the verification code was accepted after the account was disabled."],
  ])("keeps substantive notices eligible: %s", (subject, text) => {
    expect(proactiveExclusion(source(text, subject))).toBeUndefined();
  });
  it.each([
    ["Sign-in requested", "Your Authentication Code:\n482913\nExpires in 10 minutes."],
    ["Your verification code", "123456. This code expires in ten minutes. Do not share it."],
    ["Sign-in", "Your verification code is 123456. If you did not request this, ignore this message."],
    ["認証コードのお知らせ", "認証コード：349182。有効期限は10分です。"],
    ["登录验证码", "您的验证码为 823941，十分钟内有效。"],
  ])("still excludes delivered temporary credentials: %s", (subject, text) => {
    expect(proactiveExclusion(source(text, subject))).toBe("authentication_code");
  });
});
describe("substantive alternatives to stored mail previews", () => {
 const lead="Your order is confirmed. Next, you will receive a request to accept your tickets from the original ticket vendor. This preview omits the actual event details and continues with more delivery information. ";
 it("keeps event details beyond a 200-character plaintext preview", () => {
  const s={...source(lead.slice(0,200),"Your tickets are on the way"),html_body:`<p>${lead}</p><p>Concert: November 10, 2026 at 19:00. Tokyo Garden Theater.</p>`};
  expect(proactiveText(s)).toContain("November 10, 2026 at 19:00");
 });
 it("uses the substantive HTML when plaintext is only a browser-view wrapper", () => {
  const s={...source("メールがうまく表示されない方はこちらをご覧ください\nhttps://example.invalid/view","Event notice"),html_body:"<p>Workshop on November 7, 10:00–17:00. Registration required.</p>"};
  expect(proactiveText(s)).toContain("Registration required");
 });
 it("keeps ordinary reply and outgoing text from reviving HTML-only quoted obligations", () => {
  const s={...source(lead.slice(0,200),"Re: Tickets"),html_body:`<p>${lead}</p><p>Old request: send a payment.</p>`};
  expect(proactiveText(s)).not.toContain("Old request");
  expect(proactiveText({...s,subject:"Tickets",direction:"outgoing"})).not.toContain("Old request");
 });
 it("lets a confirmed personal booking reach assessment despite a receipt marker", () => {
  expect(proactiveExclusion(source("Your reservation is confirmed for November 14. Your receipt is below.","Reservation confirmation"))).toBeUndefined();
 });
});