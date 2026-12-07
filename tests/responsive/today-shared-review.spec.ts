import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { calendarSchemePreset } from "../../src/lib/calendar-scheme";

let script: string;
let css: string;

test.setTimeout(60_000);

test.beforeAll(async () => {
  const result = await build({
    entryPoints: ["tests/responsive/today.fixture.tsx"],
    bundle: true,
    write: false,
    outdir: "out",
    platform: "browser",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env": "{}",
    },
    plugins: [
      {
        name: "today-fixture",
        setup(builder) {
          builder.onResolve(
            { filter: /next\/navigation$|^next\/link$|^next-intl$|ManagerWorkspaceProvider$/ },
            (args) => ({ path: args.path, namespace: "today-fixture" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "today-fixture" }, (args) => ({
            contents:
              args.path === "next-intl"
                ? `import {createFormatter, createTranslator} from "use-intl/core"; import en from "./messages/en.json"; import ja from "./messages/ja.json"; import zh from "./messages/zh-CN.json"; const locale=()=>new URLSearchParams(window.location.search).get('locale')||'en'; export function useLocale(){return locale();} const translators=new Map(); export function useTranslations(namespace){const l=locale();const key=JSON.stringify([l,namespace]);if(!translators.has(key))translators.set(key,createTranslator({locale:l,messages:l==="ja"?ja:l==="zh-CN"?zh:en,namespace}));return translators.get(key);}
                  export function useFormatter() {
                    return createFormatter({ locale: locale(), timeZone: "UTC" });
                  }`
                : args.path === "next/navigation"
                  ? `export function usePathname(){return window.location.pathname;} export function useSearchParams(){return new URLSearchParams(window.location.search);}`
                  : args.path === "next/link"
                    ? `import React from "react"; export default function Link({children,...props}){return <a {...props}>{children}</a>}`
                    : `export function useManagerWorkspace(){return window.__todayManager;}`,
            loader: "tsx",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  script = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css =
    readFileSync("src/app/globals.css", "utf8") +
    result.outputFiles.find((file) => file.path.endsWith(".css"))!.text +
    "html,body{height:auto;overflow:auto}#root{height:100vh;display:flex}.om-today{width:100%;height:100%}";
});

for(const width of [390,1280]){
test(`shared review conversation ${width}`,async({page},info)=>{
 const sourceId="11111111-1111-4111-8111-111111111111",proposalId="22222222-2222-4222-8222-222222222222",messageId="33333333-3333-4333-8333-333333333333";
 const sentence="The clinic moved your Thursday appointment to 14:00. I’ve prepared a calendar event for your review.";
 const message={id:messageId,role:"assistant",body:sentence,createdAt:new Date().toISOString(),updateFinding:{id:"finding",summary:sentence,significance:"",nextStep:"Review the proposed event.",urgent:false,sources:[{type:"email",id:sourceId,title:"Clinic confirmation",version:"v1",body:"The appointment is at 14:00 on Thursday.",quotes:["The appointment is at 14:00 on Thursday."],links:[]}]}};
 const appointmentDay = new Date(Date.now() + 2 * 86400000).toISOString().slice(0,10);
 const packet={id:proposalId,title:"Add your confirmed appointment",summary:"The appointment is confirmed for Thursday.",reason:"Review the event before adding it.",status:"pending",updatedAt:"2026-11-10T09:00:00Z",mutations:[{id:"mutation",kind:"create_calendar_item",title:"Appointment with Dr. Lee",calendarItem:{title:"Appointment with Dr. Lee",kind:"other",startsAt:appointmentDay+"T14:00:00+09:00",endsAt:appointmentDay+"T14:45:00+09:00",location:"Central Clinic"}}],selectedMutationIds:["mutation"],dependencies:[],knowledgeSuggestions:[],canApproveSelected:true,sources:[{id:sourceId,sender:"Clinic",subject:"Clinic confirmation",summary:"Confirmed",preview:"Confirmed",receivedAt:"2026-11-10"}]};
 const quoteId="44444444-4444-4444-8444-444444444444";
 const quoteTime="2026-11-29T06:34:00Z";
 Object.assign(packet,{
  proposalSources:[{id:"source",type:"email",sourceKey:sourceId,emailMessageId:sourceId,label:"Organizer",relation:"source",receivedAt:quoteTime}],
  fieldEvidence:[
   {id:"original",proposalId,sourceId:"source",field:"reason",excerpt:"The date is confirmed."},
   {id:"time",proposalId,sourceId:"source",field:"time",excerpt:"Please arrive ten minutes early."},
   {id:"reply",proposalId,sourceId:"source",field:"reason",excerpt:quoteId+': "I can join."',quotedEmail:{id:quoteId,sender:"Conference scheduling coordinator",receivedAt:quoteTime}},
   {id:"unresolved",proposalId,sourceId:"source",field:"reason",excerpt:'55555555-5555-4555-8555-555555555555: "Time to be confirmed."'},
  ],
 });
 let approved=false,attempts=0;
 let resolveConversation!: () => void;
 let releaseUpdates!: () => void;
 const pendingUpdates = new Promise<void>(resolve => { releaseUpdates = resolve; });
 const pendingConversation = new Promise<void>(resolve => { resolveConversation = resolve; });const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:900});
 await page.route("http://today.localhost/**",async route=>{
  const url=new URL(route.request().url()),json=(body:unknown,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
  if (url.pathname === "/api/today/completed-requests") return json({ requests: [] });
  if(url.pathname==="/api/today/conversation"){await pendingConversation;return json({conversationId:"updates-1",message,standalone:false,proposalId});}
  if(url.pathname==="/api/review")return json({packets:approved?[]:[packet]});
  if(url.pathname==="/api/manager/updates/action-state")return json({actions:[{id:"action",proposalId,title:packet.title,kind:"calendar",state:approved?"saved":"review",sourceIds:[sourceId],...(approved?{object:{objectType:"calendar_item",objectId:"saved"}}:{})}],hiddenMessageIds:[]});
  if(url.pathname==="/api/approvals/proposal/"+proposalId)return json({item:{id:proposalId,kind:"proposal",title:packet.title,status:approved?"approved":"pending",view:"suggested",updated_at:packet.updatedAt},proposal:{...packet,status:approved?"approved":"pending"}});
  if(url.pathname==="/api/proposals/"+proposalId){if(++attempts===1)return json({error:"Temporary save failure. Please retry."},503);approved=true;return json({proposal:{...packet,status:"approved",mutations:[],updatedAt:"2026-11-10T09:01:00Z"},calendarSync:[]});}
  if (url.pathname === "/api/manager/updates/history") {
    await pendingUpdates;
    return json({ messages: [message], nextCursor: null });
  }
  if(url.pathname==="/api/manager/updates")return json({conversationId:"updates-1",available:true,readAt:"1970-01-01",dismissedEventIds:[]});
  if(url.pathname==="/api/workspace")return json({workspace:{tasks:[],calendarItems:[],contacts:[],notes:[],proposalBatches:[]}});
  if(url.pathname==="/api/email/messages/"+sourceId)return json({message:{id:sourceId,subject:"Clinic confirmation",sender:"Clinic",fromEmail:"clinic@example.com",receivedAt:new Date().toISOString(),workflowState:"suggestions",recommendedAction:"reply",bodyText:"The appointment is at 14:00 on Thursday.",attachments:[],recipients:[],thread:[],managerSentence:"Confirmed",replyState:"none",workState:"none",linkedRecordCount:0,triage:{queue:"needs_reply",priority:"medium",disposition:"inbox",flags:[],reason:"",summary:"Confirmed",suggestedAction:"Review",labels:[],suggestedLabels:[],dismissedLabels:[],source:"system",userLockedFields:[],version:1}}});
  if(url.pathname==="/api/email/messages/"+quoteId)return json({message:{id:quoteId,subject:"Attendee confirmation",sender:"Conference scheduling coordinator",fromEmail:"attendee@example.test",receivedAt:quoteTime,workflowState:"suggestions",recommendedAction:"reply",bodyText:"I can join.",attachments:[],recipients:[],thread:[],managerSentence:"Confirmed",replyState:"none",workState:"none",linkedRecordCount:0,triage:{queue:"needs_reply",priority:"medium",disposition:"inbox",flags:[],reason:"",summary:"Confirmed",suggestedAction:"Review",labels:[],suggestedLabels:[],dismissedLabels:[],source:"system",userLockedFields:[],version:1}}});
  if(url.pathname==="/api/email/messages")return json({messages:[],counts:{suggestions:0}});
  if(url.pathname==="/api/projects/attention"||url.pathname==="/api/projects")return json({projects:[]});
  if(url.pathname==="/api/calendar/google")return json({events:[]});
  if(url.pathname==="/api/calendar/color-scheme/v2")return json({scheme:calendarSchemePreset("simple")});
  if(url.pathname.startsWith("/api/"))return json({runs:[],actions:[],packets:[],accounts:[],enabled:false,categories:[]});
  return route.fulfill({contentType:"text/html",body:'<html><body style="margin:0"><div id="root"></div></body></html>'});
 });
 await page.goto("http://today.localhost/today");await page.addStyleTag({content:css});await page.addScriptTag({content:script});
 const reviews=page.locator(".om-today-activity");
 const eventTitle=packet.mutations[0].calendarItem.title;
 const eventRow=reviews.locator(".om-today-activity-item").filter({hasText:eventTitle});
 const openEvent=eventRow.getByRole("button",{name:/^Appointment with Dr\. Lee/});
 await expect(openEvent).toBeVisible();
 await expect(reviews.getByRole("tab", { name: "Proposals 1", exact: true })).toBeVisible();
 await openEvent.focus();
 const updatesResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/manager/updates/history");
 releaseUpdates();
 await (await updatesResponse).finished();
 await expect(eventRow.getByText("Awaiting review", { exact: true })).toBeVisible();
 await expect(eventRow).toHaveCount(1);
 await expect(reviews.getByRole("tab", { name: "Proposals 1", exact: true })).toBeVisible();
 await expect(openEvent).toBeFocused();
 await page.keyboard.press("Enter");
 let dialog=page.getByRole("dialog",{name:"Clinic confirmation",exact:true});
 const latestNote=dialog.locator(".om-update-latest-note");
 await expect(latestNote.getByText(sentence,{exact:true})).toBeVisible();
 await expect(dialog.getByRole("textbox",{name:"Message Mina"})).toBeDisabled();
 await expect(dialog.getByText("Opening conversation…")).toHaveCount(0);
 await latestNote.evaluate(note=>{note.setAttribute("data-opening-note","same");});
 resolveConversation();
 await expect(dialog.getByRole("button",{name:"Approve selected",exact:true})).toBeVisible();
 await expect(latestNote).toHaveAttribute("data-opening-note","same");
 const evidence=dialog.getByRole("region",{name:"Field evidence"});
 const citation=evidence.getByRole("button",{name:/Conference scheduling coordinator.*Nov 29, 2026/});
 const originalEvidence=evidence.locator(".om-field-evidence-list > li").filter({hasText:"The date is confirmed."});
 await expect(originalEvidence.getByRole("button")).toHaveCount(1);
 await expect(originalEvidence.getByRole("list").getByRole("listitem")).toHaveText(["The date is confirmed.","Please arrive ten minutes early."]);
 await expect(citation.locator("..").getByRole("list")).toHaveText("I can join.");
 await expect(citation.locator("time")).toHaveAttribute("datetime",quoteTime);
 await expect(evidence.getByText("Time to be confirmed.",{exact:true}).locator("..").getByRole("button")).toHaveCount(0);
 if(width===390){
  const attribution=citation.locator(".om-field-evidence-attribution");
  const sender=(await attribution.locator("span").boundingBox())!,received=(await attribution.locator("time").boundingBox())!;
  expect(received.y).toBeGreaterThanOrEqual(sender.y+sender.height);
  expect(Math.abs(received.x-sender.x)).toBeLessThan(1);
 }
 await expect(dialog.getByLabel("Calendar color")).toBeVisible();
 await citation.scrollIntoViewIfNeeded();
 await page.screenshot({path:info.outputPath("calendar-citation.png")});
 await citation.click();
 await expect(dialog.getByRole("complementary",{name:"Attendee confirmation"}).getByText("I can join.",{exact:true})).toBeVisible();
 await dialog.getByRole("button",{name:"Back to review",exact:true}).click();
 const question="Please explain the reminder.";await dialog.getByRole("textbox",{name:"Message Mina"}).fill(question);await dialog.getByRole("button",{name:"Close",exact:true}).click();
 await openEvent.click();
 dialog=page.getByRole("dialog",{name:"Clinic confirmation",exact:true});await expect(dialog.getByRole("textbox",{name:"Message Mina"})).toHaveValue(question);
 await latestNote.getByText("1 source email",{exact:true}).click();
 await latestNote.getByRole("button",{name:"The appointment is at 14:00 on Thursday.",exact:true}).click();await expect(dialog.getByRole("region",{name:"Email conversation"}).getByText("The appointment is at 14:00 on Thursday.",{exact:true})).toBeVisible();await dialog.getByRole("button",{name:"Back to Mina",exact:true}).click();await expect(dialog.getByRole("textbox",{name:"Message Mina"})).toHaveValue(question);
 await dialog.getByRole("button",{name:"Approve selected",exact:true}).click();await expect(dialog.getByRole("alert").filter({hasText:"Temporary save failure"})).toBeVisible();await expect(eventRow).toHaveCount(1);
 await dialog.getByRole("button",{name:"Approve selected",exact:true}).click();await expect(dialog.getByText("Added to calendar",{exact:true})).toBeVisible();await dialog.getByRole("button",{name:"Close",exact:true}).click();
 await expect(reviews.getByRole("tab",{name:"Proposals 0",exact:true})).toBeVisible();await expect(openEvent).toHaveCount(0);
 const a=await reviews.boundingBox(),b=await page.getByRole("region",{name:"Do next"}).boundingBox();if(width===1280){expect(a!.x).toBeLessThan(b!.x);expect(a!.y).toBeLessThan(b!.y);}
 await page.screenshot({path:info.outputPath("shared-review-completed.png"),fullPage:true});expect(errors).toEqual([]);
});
}

for (const width of [390, 1280]) {
  test(`calendar edit comparison in Today at ${width}px`, async ({ page }, info) => {
    const sourceId = "11111111-1111-4111-8111-111111111111";
    const proposalId = "22222222-2222-4222-8222-222222222222";
    const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const summary = "Move the workshop lunch to the new venue.";
    const email = { id: sourceId, sender: "Workshop organizer", subject: "Workshop schedule has changed" };
    const packet = {
      id: proposalId, status: "pending", updatedAt: new Date().toISOString(),
      title: "Workshop lunch", summary, reason: summary, source: { type: "email", email }, calendarTimeZone: "Asia/Tokyo",
      mutations: [{ id: "event-edit", kind: "update_calendar_item", calendarItemId: "saved-event",
        patch: { title: "Workshop lunch", startsAt: day(3) + "T02:45:00Z", endsAt: day(3) + "T04:45:00Z", allDay: false, location: "New venue" },
        reason: summary, evidence: ["Lunch starts at 11:45."] }],
      currentCalendarItems: [{ id: "saved-event", title: "Workshop dinner", startsAt: day(6) + "T12:00:00Z", allDay: true, location: "Original venue" }],
      selectedMutationIds: ["event-edit"], dependencies: [], canApproveSelected: true,
      fieldEvidence: [{ id: "quote", proposalId, field: "time", excerpt: "Lunch starts at 11:45.", sourceId: "source" }],
      proposalSources: [{ id: "source", type: "email", sourceKey: sourceId, emailMessageId: sourceId, label: email.sender, subject: email.subject, relation: "source" }],
    };
    await page.setViewportSize({ width, height: 900 });
    await page.route("http://today.localhost/**", route => {
      const url = new URL(route.request().url());
      const json = (body: unknown) => route.fulfill({ json: body });
      if (url.pathname === "/api/today/conversation") return json({
        conversationId: "review-thread", standalone: true, proposalId,
        message: { id: "seed", role: "assistant", body: summary, todayReview: { kind: "proposal", id: proposalId, sourceIds: [sourceId] } },
      });
      if (url.pathname === "/api/review") return json({ packets: [packet] });
      if (url.pathname === "/api/approvals/proposal/" + proposalId) return json({
        item: { id: proposalId, kind: "proposal", title: packet.title, status: "pending", view: "suggested" }, proposal: packet,
      });
      if (url.pathname === "/api/workspace") return json({ workspace: { tasks: [], calendarItems: [], contacts: [], notes: [], proposalBatches: [] } });
      if (url.pathname.startsWith("/api/")) return json({ messages: [], requests: [], events: [], projects: [], actions: [], hiddenMessageIds: [], runs: [], packets: [] });
      return route.fulfill({ contentType: "text/html", body: '<html><body style="margin:0"><div id="root"></div></body></html>' });
    });
    await page.goto("http://today.localhost/today");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: /^Workshop lunch.*Review calendar change/ }).click();
    const dialog = page.getByRole("dialog", { name: "Proposal" });
    const comparison = dialog.locator(".om-calendar-change-comparison");
    await expect(comparison).toContainText(/Current calendar.*Workshop dinner.*All day.*Original venue/);
    await expect(comparison).toContainText(/Proposed change.*Workshop lunch.*11:45.*1:45.*New venue/);
    await expect(dialog.getByText(summary, { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: email.subject })).toHaveCount(1);
    const quote = dialog.getByText("Lunch starts at 11:45.", { exact: true });
    await expect(quote).toBeHidden();
    await dialog.getByText("Supporting quotes", { exact: true }).click();
    await expect(quote).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Approve calendar change" })).toBeVisible();
    expect(await comparison.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("calendar-edit-review.png") });
  });
}
