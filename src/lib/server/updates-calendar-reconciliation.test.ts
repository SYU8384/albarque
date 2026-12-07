import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  calendar:vi.fn(), retrieve:vi.fn(), current:vi.fn(), files:vi.fn(), invoke:vi.fn(),
  settings:vi.fn(), getSource:vi.fn(), canAutomate:vi.fn(),
}));
vi.mock("./updates-calendar-context", () => ({listPrimaryCalendarOccurrences:m.calendar}));
vi.mock("./email-evidence", () => ({calendarReviewThreadLimit:10,retrieveEmailEvidence:m.retrieve,evidencePacketCurrent:m.current}));
vi.mock("./sent-review-attachments", () => ({loadReviewAttachments:m.files}));
vi.mock("./ai-capabilities", () => ({canRunAiJob:vi.fn(async () => true)}));
vi.mock("./agent-invocation", () => ({resolveAgentInvocation:vi.fn(async () => ({run:m.invoke,workspace:{bootstrapAnswers:{voicePreset:"warm_friend"}}}))}));
vi.mock("./agent-usage", () => ({recordAgentUsageEvent:vi.fn(async () => undefined)}));
vi.mock("./email-account-policy", () => ({
  canAutomateEmail:m.canAutomate,
  withEmailAutomation:(_user:string,_id:string,_at:string,_db:unknown,run:()=>unknown) => run(),
}));
vi.mock("./connected-update-source", () => ({
  connectedSettings:m.settings, getConnectedUpdateSource:m.getSource,
  updateData:async (query:PromiseLike<{data:unknown}>) => (await query).data,
}));
import { defaultUpdatesPreferences } from "@/lib/updates-policy";
import { assessCalendarReview, calendarReviewKey, scanCalendarReviews } from "./updates-calendar-reconciliation";

function readPromptSources(prompt: string) {
  const sources: Array<{excerpts:string[]}> = JSON.parse(prompt.split("Untrusted data: ")[1]);
  return sources.map((source, sourceIndex) => ({
    excerpts:source.excerpts.map((text, excerptIndex) => {
      const match = /^\[(context|\d+:\d+)\] (.*)$/.exec(text);
      expect(match?.[1]).toMatch(new RegExp("^(context|"+sourceIndex+":"+excerptIndex+")$"));
      return match![2];
    }),
  }));
}

const now = new Date("2026-11-06T10:00:00+09:00");
const settings = {user_id:"owner",paused:false,locale:"en",time_zone:"Asia/Tokyo",watch_after:now.toISOString(),
  connected_preferences:defaultUpdatesPreferences};
const notice = {id:"old-mail",subject:"Schedule for Joint Seminar",sender:"Nolan <nolan@example.test>",
  received_at:"2026-10-11T01:00:00Z",text_body:"Please find the schedule attached.",direction:"incoming",
  source_version:"old-revision",account_key:"owner-mail",thread_key:"seminar"};
const calendar = [
  {id:"google:tue",title:"Nolan joint seminar",startsAt:"2026-11-10T10:40:00+09:00",endsAt:"2026-11-10T12:20:00+09:00"},
  {id:"google:thu",title:"Nolan seminar",startsAt:"2026-11-12T10:40:00+09:00",endsAt:"2026-11-12T12:20:00+09:00",seriesId:"regular"},
];
function store() {
  let checkpoint: {payload:unknown}|undefined;
  const jobs = new Map<string,Record<string,any>>();
  const filters: string[] = [];
  const state = {recent:[] as Array<{id:string;subject:string;sender:string;processed_at:string}>, failEnqueue:false};
  const db = {rpc:vi.fn(async (_name:string,_args:unknown)=>({data:"published"})),from: (table: string) => {
    let senderLookup = false;
    const q:any = {select:()=>q,eq:(key:string,value:string)=>{if(key==="user_id")filters.push(value);return q;},
      gt:()=>q,gte:()=>q,lte:()=>q,order:()=>q,limit:()=>q,or:()=>q,ilike:()=>{senderLookup=true;return q;},
      maybeSingle:async()=>({data:checkpoint}),
      then:(resolve:(value:unknown)=>void)=>resolve({data:table==="email_messages"?(senderLookup?[notice]:state.recent):[]}),
      upsert:async (rows:any)=> {
        if (table==="manager_update_calendar_cache") checkpoint=rows;
        else {
          if(state.failEnqueue) throw new Error("enqueue interrupted");
          for(const row of rows) if(!jobs.has(row.version))jobs.set(row.version,row);
        }
        return {data:null};
      },
      update:(result:Record<string,any>) => {
        const out:any = {eq:(field:string,value:string)=>{if(field==="id"){const job=[...jobs.values()].find(row=>row.id===value);if(job)Object.assign(job,result);}return out;},gt:async()=>({data:null})};
        return out;
      },
    };
    return q;
  }};
  return {db:db as any,jobs,filters,state};
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.setSystemTime(now);
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","shadow");
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW_OWNER_ID","owner");
  m.settings.mockResolvedValue(settings);
  m.calendar.mockResolvedValue(calendar);
  m.retrieve.mockResolvedValue({sources:[notice],fingerprint:"mail-version"});
  m.current.mockResolvedValue(true);
  m.getSource.mockResolvedValue({version:"canonical-email-revision"});
  m.canAutomate.mockResolvedValue(true);
  m.files.mockResolvedValue([
    {filename:"Joint Seminar.pdf",status:"read",sections:[{location:"Page 1",text:"Tuesday 10 November, 10:40–12:20. Room 210."}]},
    {filename:"Seminar E-MAIL LIST.pdf",status:"read",sections:[{location:"Page 1",text:"Unrelated contact details"}]},
  ]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

it.each(["shadow","on"])("reuses an older PDF and gates calendar delivery in %s mode", async (mode) => {
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW",mode);
  const {db,jobs,filters}=store();
  await scanCalendarReviews(settings,db,now);
  await scanCalendarReviews(settings,db,now);
  expect(jobs.size).toBe(1);
  const job=[...jobs.values()][0];
  expect(job.temporal_key).toBe(calendarReviewKey);
  Object.assign(job,{id:"job",lease_token:"lease",created_at:now.toISOString()});
  m.invoke.mockImplementation(async (_input,options) => {
    await options.beforeInference();
    expect(options.disableTools).toBe(true);
    expect(options.timeoutMs).toBe(95_000);
    expect(options.reasoningEffort).toBe("medium");
    expect(options.backgroundPrompt).toContain("At most 16 evidence references and 8 confirmed facts");
    expect(options.backgroundPrompt).toContain("Tuesday 10 November, 10:40–12:20. Room 210.");
    expect(options.backgroundPrompt).not.toContain("Unrelated contact details");
    expect(options.backgroundPrompt).toContain("2026-11-12T10:40:00+09:00");
    expect(options.backgroundPrompt).toContain("Never suggest duplicating an event");
    expect(options.backgroundPrompt).toContain("compare every future calendar occurrence with its listed week");
    expect(options.backgroundPrompt).toContain("Use friendly, conversational language.");
    expect(options.backgroundPrompt).toContain("Never mention internal indexes, eventIndex numbers");
    const refs = readPromptSources(options.backgroundPrompt);
    expect(refs[1].excerpts).not.toContain(notice.subject);
    const evidence = [
      {source:0,excerpt:refs[0].excerpts.findIndex((value:string)=>value.includes("2026-11-12"))},
      {source:1,excerpt:refs[1].excerpts.findIndex((value:string)=>value.includes("Tuesday 10 November"))},
    ];
    const judgment={decision:"surface",reason:"stale_recurring_slot",summary:"Thursday Nov 12 remains on your calendar.",
      significance:"The schedule lists Tuesday Nov 10.",nextStep:"Review the Thursday Nov 12 occurrence.",urgent:false,confidence:.96,
      evidence,confirmedFacts:[{text:"The calendar and schedule list different dates.",evidence}]};
    const heading = refs[1].excerpts.findIndex((value:string)=>value.startsWith("Attachment:"));
    expect(heading).toBeGreaterThanOrEqual(0);
    const headingEvidence = [evidence[0], { source: 1, excerpt: heading }];
    expect(options.validateResponse({reply:JSON.stringify({...judgment, evidence:headingEvidence,
      confirmedFacts:[{text:"The dates differ.", evidence:headingEvidence}]})})).toBe(false);
    const reply=JSON.stringify(judgment);
    expect(options.validateResponse({reply})).toBe(true);
    return {reply};
  });
  await assessCalendarReview(job as any,db);
  expect(m.retrieve).toHaveBeenCalledWith("owner",expect.objectContaining({seedIds:["old-mail"],automatic:true}),db);
  expect(m.files).toHaveBeenCalledWith("owner","old-mail",db);
  if (mode==="shadow") {
    expect(db.rpc).not.toHaveBeenCalled();
    expect(job.assessment).toMatchObject({shadow:true,decision:"surface",nextStep:"Review the Thursday Nov 12 occurrence.",
      citations:[{type:"calendar"},{type:"email",id:"old-mail"}]});
  } else {
    expect(db.rpc).toHaveBeenCalledWith("om_publish_calendar_review",expect.objectContaining({
      p_user:"owner",p_job:"job",p_token:"lease",
      p_assessment:expect.objectContaining({decision:"surface",nextStep:"Review the Thursday Nov 12 occurrence.",
        reviewOccurrences:expect.arrayContaining([expect.objectContaining({id:"google:thu"})])}),
      p_sources:[expect.objectContaining({type:"email",id:"old-mail",version:"canonical-email-revision"})],
    }));
  }
  expect(new Set(filters)).toEqual(new Set(["owner"]));
});

it("does not read email when disabled or classify removals during a provider outage", async () => {
  const {db,jobs}=store();
  await scanCalendarReviews(settings,db,now);
  m.calendar.mockRejectedValueOnce(new Error("unavailable"));
  await expect(scanCalendarReviews(settings,db,now)).rejects.toThrow("unavailable");
  expect(jobs.size).toBe(1);
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","off");
  await scanCalendarReviews(settings,db,now);
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","shadow");
  await scanCalendarReviews({...settings,user_id:"another-owner"},db,now);
  expect(m.calendar).toHaveBeenCalledTimes(2);
  expect(m.retrieve).not.toHaveBeenCalled();
});

it("checks email policy before reading the attachment or running the model", async () => {
  const {db,jobs}=store();
  await scanCalendarReviews(settings,db,now);
  const job=[...jobs.values()][0];
  Object.assign(job,{id:"job",lease_token:"lease",created_at:now.toISOString()});
  m.canAutomate.mockResolvedValue(false);
  await assessCalendarReview(job as any,db);
  expect(job.assessment).toMatchObject({reason:"calendar_review_email_policy"});
  expect(m.files).not.toHaveBeenCalled();
  expect(m.invoke).not.toHaveBeenCalled();
});


it("resumes an interrupted enqueue and rechecks when the organizer sends a correction", async () => {
  const {db,jobs,state}=store();
  state.failEnqueue=true;
  await expect(scanCalendarReviews(settings,db,now)).rejects.toThrow("enqueue interrupted");
  expect(jobs.size).toBe(0);
  state.failEnqueue=false;
  await scanCalendarReviews(settings,db,now);
  expect(jobs.size).toBe(1);
  const previous=[...jobs.values()][0];
  Object.assign(previous,{id:"previous",lease_token:"lease",created_at:now.toISOString()});
  state.recent.push({id:"correction",subject:"Change of plan",sender:notice.sender,processed_at:now.toISOString()});
  await scanCalendarReviews(settings,db,now);
  await scanCalendarReviews(settings,db,now);
  expect(jobs.size).toBe(2);
  await assessCalendarReview(previous as any,db);
  expect(previous.assessment).toMatchObject({reason:"calendar_review_inactive"});
  expect(m.invoke).not.toHaveBeenCalled();
});
it("includes past recurring discrepancies in the bounded assessment window",async()=>{
 const {db,jobs}=store();
 m.calendar.mockResolvedValue([{id:"google:past-tue",title:"Nolan joint seminar",startsAt:"2026-10-27T10:40:00+09:00",endsAt:"2026-10-27T12:20:00+09:00"},{id:"google:past-thu",title:"Nolan seminar",startsAt:"2026-10-29T10:40:00+09:00",endsAt:"2026-10-29T12:20:00+09:00",seriesId:"regular"}]);
 await scanCalendarReviews(settings,db,now);
 expect(m.calendar.mock.calls[0][1]).toBe(now.getTime()-60*86400000);expect(jobs.size).toBe(1);
});
it("persists individually cited deletion proposals with complete attachment fingerprints",async()=>{
 vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","on");const {db,jobs}=store();await scanCalendarReviews(settings,db,now);const job=[...jobs.values()][0];Object.assign(job,{id:"job",lease_token:"lease",created_at:now.toISOString()});
 m.files.mockResolvedValue([{attachmentId:"pdf",messageId:"old-mail",filename:"Joint Seminar.pdf",sha256:"hash",status:"read",sections:[{location:"Page 1",text:"Tuesday 10 November, 10:40–12:20. Room 210."}]}]);
 m.invoke.mockImplementation(async (_input,options)=>{
  const refs=readPromptSources(options.backgroundPrompt);const calendarRef={source:0,excerpt:refs[0].excerpts.findIndex((text:string)=>text.includes("2026-11-12"))};const emailRef={source:1,excerpt:refs[1].excerpts.findIndex((text:string)=>text.includes("Tuesday 10 November"))};const evidence=[calendarRef,emailRef];
  const reply=JSON.stringify({decision:"surface",reason:"stale",summary:"Thursday remains.",significance:"The schedule lists Tuesday.",nextStep:"Review Thursday.",urgent:false,confidence:.96,evidence,confirmedFacts:[{text:"The dates differ.",evidence}],deletionProposals:[{eventId:"google:thu",reason:"Tuesday replaces Thursday.",evidence:[emailRef]}]});expect(options.validateResponse({reply})).toBe(true);return {reply};
 });
 await assessCalendarReview(job as any,db);expect(db.rpc).toHaveBeenCalledWith("om_publish_calendar_review",expect.objectContaining({p_assessment:expect.objectContaining({reviewDeletionProposals:[expect.objectContaining({occurrence:expect.objectContaining({id:"google:thu"}),evidence:[expect.objectContaining({sourceId:"old-mail",location:"Attachment: Joint Seminar.pdf, Page 1"})]})],reviewAttachmentChecks:[{messageId:"old-mail",attachments:[{id:"pdf",sha256:"hash"}],complete:true}]})}));
});
it("keeps the finding informational when related email coverage is truncated",async()=>{
 vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW","on");const {db,jobs}=store();await scanCalendarReviews(settings,db,now);const job=[...jobs.values()][0];Object.assign(job,{id:"job",lease_token:"lease",created_at:now.toISOString()});
 m.retrieve.mockResolvedValue({sources:[notice],fingerprint:"mail-version",coverage:{truncated:true}});m.files.mockResolvedValue([{attachmentId:"pdf",messageId:"old-mail",filename:"Joint Seminar.pdf",sha256:"hash",status:"read",sections:[{location:"Page 1",text:"Tuesday 10 November, 10:40–12:20. Room 210."}]}]);
 m.invoke.mockImplementation(async (_input,options)=>{const refs=readPromptSources(options.backgroundPrompt);const evidence=[{source:0,excerpt:refs[0].excerpts.findIndex((text:string)=>text.includes("2026-11-12"))},{source:1,excerpt:refs[1].excerpts.findIndex((text:string)=>text.includes("Tuesday 10 November"))}];return {reply:JSON.stringify({decision:"surface",reason:"stale",summary:"Thursday remains.",significance:"Tuesday listed.",nextStep:"Review Thursday.",urgent:false,confidence:.96,evidence,confirmedFacts:[{text:"Dates differ.",evidence}],deletionProposals:[{eventId:"google:thu",reason:"Tuesday replaces Thursday.",evidence:[evidence[1]]}]})};});
 await assessCalendarReview(job as any,db);expect(db.rpc).toHaveBeenCalledWith("om_publish_calendar_review",expect.objectContaining({p_assessment:expect.objectContaining({reviewDeletionProposals:[]})}));
});

it("publishes five individually supported occurrences while leaving a tentative date for review", async () => {
  vi.stubEnv("ALBARQUE_UPDATES_CALENDAR_REVIEW", "on");
  const {db,jobs} = store();
  const confirmed = ["2026-11-19", "2026-11-26", "2026-12-03", "2026-12-17", "2027-01-07"];
  const tentative = "2026-12-10";
  const recurring = [...confirmed, tentative].map(date => ({
    id: "google:thu-" + date,
    title: "Nolan seminar",
    startsAt: date + "T10:40:00+09:00",
    endsAt: date + "T12:20:00+09:00",
    seriesId: "regular",
  }));
  m.calendar.mockResolvedValue([{...calendar[0], startsAt:"2026-11-17T10:40:00+09:00"}, ...recurring]);
  const schedule = [

    "Nov 19 moved to Nov 17.",
    "Nov 26 moved to Nov 24.",
    "Dec 3 moved to Dec 1.",
    "Dec 17 moved to Dec 15.",
    "Jan 7 canceled for winter break.",
    "Dec 10 still tentative. Please wait for confirmation.",
  ];
  m.files.mockResolvedValue([{attachmentId:"pdf", filename:"Joint Seminar.pdf", sha256:"hash",
    status:"read", sections:[{location:"Page 1", text:schedule.join("\n")}]}]);
  await scanCalendarReviews(settings, db, now);
  const job = [...jobs.values()][0];
  Object.assign(job, {id:"job", lease_token:"lease", created_at:now.toISOString()});
  m.invoke.mockImplementation(async (_input, options) => {
    const [events, mail] = readPromptSources(options.backgroundPrompt);
    expect(options.backgroundPrompt).toContain("At most 16 evidence references and 8 confirmed facts");
    const emailRefs = schedule.map((line, index) => {
      expect(mail.excerpts).toContain(line);
      return {source:1, excerpt:mail.excerpts.indexOf(schedule[index])};
    });
    const calendarRefs = [...confirmed, tentative].map(date => ({source:0, excerpt:events.excerpts.findIndex((line:string) => line.includes(date))}));
    const evidence = [...calendarRefs, ...emailRefs];
    const judgment = {
      decision:"surface", reason:"stale", summary:"Five Thursday entries remain.", significance:"The revised dates and break are confirmed.",
      nextStep:"Review the five removals and check Dec 10 separately.", urgent:false, confidence:.96, evidence:[...calendarRefs, {source:1, excerpt:0}],
      confirmedFacts:[{text:"Five occurrences changed and one remains tentative.", evidence}],
      deletionProposals:confirmed.map((_date, index) => ({
        eventIndex: JSON.parse(events.excerpts[calendarRefs[index].excerpt].replace("Current: ", "")).eventIndex,
        reason:schedule[index], evidence:[emailRefs[index]],
      })),
    };
    const validate = (value: unknown) => options.validateResponse({reply:JSON.stringify(value)});
    expect(validate(judgment)).toBe(true);
    expect(validate({...judgment, summary:"Review event 11 on Dec 10."})).toBe(false);
    expect(validate({...judgment, nextStep:"Review calendar event 14 for Jan 7."})).toBe(false);
    expect(validate({...judgment, significance:"The eventIndex 11 conflicts with the talk."})).toBe(false);
    expect(validate({...judgment, deletionProposals:[{...judgment.deletionProposals[0], reason:"Remove calendar event 14."}]})).toBe(false);
    expect(validate({...judgment, deletionProposals:[judgment.deletionProposals[0], judgment.deletionProposals[0]]})).toBe(false);
    expect(validate({...judgment, deletionProposals:[{...judgment.deletionProposals[0], evidence:[{source:1, excerpt:0}]}]})).toBe(false);
    return {reply:JSON.stringify(judgment)};
  });
  await assessCalendarReview(job as any, db);
  expect(db.rpc).toHaveBeenCalledWith("om_publish_calendar_review", expect.objectContaining({
    p_assessment: expect.objectContaining({
      reviewDeletionProposals: confirmed.map(date => expect.objectContaining({
        occurrence: expect.objectContaining({id:"google:thu-" + date}),
      })),
    }),
  }));
});
