import { StrictMode, useState } from "react";
import { UpdatesHistoryView } from "./UpdatesHistoryView";
import { beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatMessage } from "@/lib/types";
const m = vi.hoisted(() => ({ toast: vi.fn(), sharedActions: [] as import("@/lib/shared-update-actions").SharedUpdateAction[], send: vi.fn().mockResolvedValue({}), translate: (key: string) => key, get: vi.fn(), enqueue: vi.fn(), prepare: vi.fn(), fetch: vi.fn(), update: vi.fn(), runs: [] as any[] }));
vi.mock("next-intl", () => ({ useLocale: () => "en", useTranslations: () => m.translate }));
vi.mock("next/dynamic", () => ({ default: () => function Reader() {
 const [expanded,setExpanded]=useState(false);
 return <div><p>Full original email</p><button onClick={()=>setExpanded(value=>!value)}>Toggle details</button>{expanded&&<p>Expanded source details</p>}</div>;
} }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ userId:"owner", assistantName: "Alex", workspace: {}, updateWorkspaceState: m.update }) }));
vi.mock("./use-manager-chat-runs", () => ({ useManagerChatRuns: () => ({ runs: m.runs, enqueue: m.enqueue, retry: vi.fn(), refreshFailed: false }) }));
vi.mock("@/lib/api/client", () => ({ apiGet: m.get, apiSend: m.send }));
vi.mock("@/lib/api/workspace", () => ({ getWorkspace: async () => ({ workspace: {} }) }));
vi.mock("@/lib/calendar-intake-attachments", async original => ({ ...await original<typeof import("@/lib/calendar-intake-attachments")>(), prepareCalendarAttachment: m.prepare }));
vi.mock("@/components/primitives/Toast", () => ({ useOptionalToast: () => ({toast:m.toast}) }));
import { UpdateItemDetail } from "./UpdateItemDetail";
const message: ChatMessage = { id: "update", role: "assistant", body: "Your Fever ticket is for Candlelight. Shall I add it to your calendar?",
 calendarGap: { sourceId: "email", sourceVersion: "v1", event: { title:"Candlelight",startsAt:"2026-11-07T08:30:00Z",location:"観世能楽堂",timeZone:"Asia/Tokyo" },
 relatedLinks: [{url:"https://feverup.com/tickets/private",label:"Tickets",anchorText:"Fever ticket",placement:"summary",provenance:{kind:"source",sourceType:"email",sourceId:"email",sourceVersion:"v1"},verifiedAt:"2026-11-07T00:00:00Z"}] } };
it("links a published recurring finding to its original conversation and drafts", () => {
  const taskId = "20000000-0000-4000-8000-000000000001", runId = "30000000-0000-4000-8000-000000000002";
  render(<UpdateItemDetail message={{ id: "report", role: "assistant", body: "New results", recurringTaskMatches: [],
    recurringPublication: { taskId, runId } }} conversationId="feed" />);
  const href = "/manager?tab=tasks&kind=recurring&task=" + taskId + "&run=" + runId;
  expect(screen.getByRole("link", { name: "Discuss this run" })).toHaveAttribute("href", href + "&focus=reply");
  expect(screen.getByRole("link", { name: "Open run drafts" })).toHaveAttribute("href", href + "&focus=drafts");
  expect(screen.queryByRole("textbox", { name: "Message Alex" })).toBeNull();
});

it("prepares a follow-up only for the recurring match the user selects", async () => {
  m.enqueue.mockClear();
  render(<UpdateItemDetail message={{ id: "recurring", role: "assistant", body: "New results", recurringTaskMatches: [
    { title: "New grant", url: "https://example.org/grant", snippet: "" },
    { title: "New job", url: "https://example.org/job", snippet: "" },
  ] }} conversationId="feed" />);
  const job = screen.getByRole("link", { name: "New job" }).closest("li")!;
  await userEvent.click(within(job).getByRole("button", { name: "Draft an email" }));
  const composer = screen.getByRole("textbox", { name: "Message Alex" });
  expect((composer as HTMLTextAreaElement).value).toContain("https://example.org/job");
  expect((composer as HTMLTextAreaElement).value).not.toContain("https://example.org/grant");
  expect(m.enqueue).not.toHaveBeenCalled();
});

it("keeps visited source readers mounted with independent reading state", async () => {
 render(<UpdateItemDetail message={{...message, updateFinding:{id:"finding",summary:"Ticket",significance:"",nextStep:"",urgent:false,sources:[{type:"email",id:"other",title:"Second source",version:"v1",body:"Venue details",quotes:["Venue details"],links:[]}]}}} conversationId="feed" />);
 await userEvent.click(screen.getByRole("button",{name:"Original email"}));
 await userEvent.click(screen.getByRole("button",{name:"Toggle details"}));
 await userEvent.click(screen.getByRole("button",{name:"Back to Alex"}));
 expect(screen.getByText("Expanded source details")).not.toBeVisible();
 await userEvent.click(screen.getByRole("button",{name:"Second source"}));
 expect(screen.getByText("Expanded source details")).not.toBeVisible();
 await userEvent.click(screen.getByRole("button",{name:"Back to Alex"}));
 await userEvent.click(screen.getByRole("button",{name:"Original email"}));
 expect(screen.getByText("Expanded source details")).toBeVisible();
});
beforeEach(() => {
 sessionStorage.clear();
 vi.clearAllMocks(); m.sharedActions=[]; m.runs = []; m.get.mockResolvedValue({messages:[]});
 m.enqueue.mockResolvedValue({id:"run",status:"queued"});
 m.prepare.mockImplementation(async (file:File) => ({name:file.name,dataUrl:"data:"+file.type+";base64,QQ==",contentType:file.type}));
 m.fetch.mockResolvedValue(new Response(JSON.stringify({suggestion:{title:"Candlelight"}}),{headers:{"Content-Type":"application/json"}}));
 vi.stubGlobal("fetch",(url:string,init?:RequestInit)=>url.startsWith("/api/manager/updates/action-state?")?Promise.resolve(new Response(JSON.stringify({actions:m.sharedActions,hiddenMessageIds:[]}))):m.fetch(url,init));
});
it("shows cited support in existing updates without exposing retrieved newsletters or coupons", async () => {
 const source=(id:string,title:string,quotes?:string[])=>({type:"email" as const,id,title,version:"v1",body:"Exact supporting source excerpt",links:[],quotes});
 render(<UpdateItemDetail message={{id:"vote-smart",role:"assistant",body:"Vote Smart replied.",updateFinding:{id:"f",summary:"Vote Smart replied.",significance:"",nextStep:"",urgent:false,sources:[
  source("reply","Vote Smart API – Research Inquiry",["Exact supporting source excerpt"]),
  source("coupon","8%OFF クーポン",[]),source("newsletter","Inside: AI newsletter"),
  source("blank","Blank citation",["   "]),source("invented","Invented citation",["This is not in the source"]),
 ]}}} conversationId="feed" />);
 expect(screen.getByRole("button",{name:"Vote Smart API – Research Inquiry"})).toBeVisible();
 expect(screen.queryByRole("button",{name:"8%OFF クーポン"})).toBeNull();
 expect(screen.queryByRole("button",{name:"Inside: AI newsletter"})).toBeNull();
 expect(screen.queryByRole("button",{name:"Blank citation"})).toBeNull();
 expect(screen.queryByRole("button",{name:"Invented citation"})).toBeNull();
 await userEvent.click(screen.getByRole("button",{name:"Vote Smart API – Research Inquiry"}));
 expect(screen.getByText("Full original email")).toBeVisible();
});
it("requires cited evidence for legacy source references too", () => {
 const highlight={kind:"attention" as const,summary:"Your helpdesk request was declined.",significance:"",nextStep:"",replyAppropriate:false,
  evidence:[{messageId:"reply",quote:"Please attach your student ID."}],
  sourceReferences:[{messageId:"reply",label:"Helpdesk reply"},{messageId:"coupon",label:"Unrelated coupon"}]};
 render(<UpdateItemDetail message={{id:"legacy",role:"assistant",body:highlight.summary,proactive:{eventId:"f",sourceMessageId:"reply",sender:"Helpdesk",receivedAt:"2026-11-10",highlight}}} conversationId="feed" />);
 expect(screen.getAllByRole("button",{name:"Helpdesk reply"})).toHaveLength(1);
 expect(screen.queryByRole("button",{name:"Unrelated coupon"})).toBeNull();
});
it.each([false, undefined, true])("only loads the deletion review for an actionable schedule finding (%s)", async hasDeletionProposals => {
 const summary = "Six seminar dates need review.";
 m.fetch.mockImplementation(async () => new Response(JSON.stringify({proposals:[]})));
 render(<UpdateItemDetail message={{
  id:"schedule", role:"assistant", body:summary,
  updateFinding:{id:"finding", summary, significance:"", nextStep:"", urgent:false, sources:[],
   calendarReview:{key:"seminar", hasDeletionProposals}},
 }} conversationId="feed" />);


 if (hasDeletionProposals) {
  expect(await screen.findByText("There are no proposed removals for this schedule.")).toBeVisible();
  expect(m.fetch).toHaveBeenCalledWith("/api/manager/updates/schedule-review?id=finding&view=saved", expect.anything());
 } else {
  expect(screen.getByText(summary)).toBeVisible();
  expect(screen.queryByRole("heading", {name:"Calendar schedule review"})).toBeNull();
  expect(m.fetch).not.toHaveBeenCalledWith(expect.stringContaining("/schedule-review?"), expect.anything());
 }
});
it("shows the published calendar proposals on the first paint in Today", () => {
 const summary = "A joint seminar date is stale.";
 const proposal = {occurrence:{id:"google:one",title:"Joint Seminar",startsAt:"2026-11-19T10:40:00+09:00"},
  reason:"Moved to Tuesday",evidence:[{sourceId:"mail",title:"Schedule",quote:"Tuesday Nov 17"}]};
 render(<UpdateItemDetail message={{
  id:"schedule",role:"assistant",body:summary,createdAt:"2026-11-19T02:18:00Z",
  updateFinding:{id:"finding",summary,significance:"",nextStep:"Confirm Dec 10 separately.",urgent:false,sources:[],
   calendarReview:{key:"seminar",hasDeletionProposals:true,deletionProposals:[proposal]}},
 }} conversationId="feed" />);
 expect(screen.getByText("Moved to Tuesday")).toBeVisible();
 expect(screen.getByText("Confirm Dec 10 separately.")).toBeVisible();
 expect(m.fetch).not.toHaveBeenCalledWith(expect.stringContaining("/schedule-review"), expect.anything());
});
it("retains the explicit email occurrence supporting a schedule warning", () => {
 const event={id:"booking",type:"email" as const,version:"v1",title:"Booking",startsAt:"2026-11-12T10:00:00Z",endsAt:"2026-11-12T11:00:00Z",location:"Hall",tentative:false};
 const finding={id:"f",summary:"Two bookings overlap.",significance:"",nextStep:"",urgent:false,
  scheduleRisks:[{kind:"overlap" as const,first:event,second:{...event,id:"calendar",type:"calendar" as const},minutes:60}],
  sources:[{type:"email" as const,id:"booking",version:"v1",title:"Confirmed booking",body:"Booking details",links:[]},
   {type:"email" as const,id:"context",version:"v1",title:"Unrelated newsletter",body:"News",links:[]}]};
 render(<UpdateItemDetail message={{id:"schedule",role:"assistant",body:finding.summary,updateFinding:finding}} conversationId="feed" />);
 expect(screen.getByRole("button",{name:"Confirmed booking"})).toBeVisible();
 expect(screen.queryByRole("button",{name:"Unrelated newsletter"})).toBeNull();
});
it("uses the configured manager name, links ticket words externally, and returns from the separate email source with draft intact", async () => {
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 expect(screen.getByRole("link",{name:"Fever ticket"})).toHaveAttribute("href","https://feverup.com/tickets/private");
 expect(document.querySelector(".om-update-message-sources")).toHaveTextContent("Original email");
 const input=screen.getByRole("textbox",{name:"Message Alex"});
 await userEvent.type(input,"The performance lasts 90 minutes");
 await userEvent.click(screen.getByRole("button",{name:"Original email"}));
 expect(screen.getByText("Full original email")).toBeVisible();
 await userEvent.click(screen.getByRole("button",{name:"Back to Alex"}));
 expect(input).toHaveValue("The performance lasts 90 minutes");
 expect(screen.queryByText(/Adjust with/)).toBeNull();
 expect(screen.queryByText(/Paste an image/)).toBeNull();
});
it("adds a fully timed event directly without sending a chat message or consuming the draft", async () => {
 m.fetch.mockImplementation(async (_url:string, init?:RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? {saved:true} : {suggestion:{...message.calendarGap!.event, endsAt:"2026-11-07T10:00:00.000Z"},revision:"v1"})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.type(screen.getByRole("textbox"),"Unsent question");
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 await screen.findByText("On your calendar");
 expect(m.enqueue).not.toHaveBeenCalled();
 expect(screen.getByRole("textbox")).toHaveValue("Unsent question");
 expect(m.fetch).toHaveBeenCalledWith(expect.stringContaining("ticket-calendar?"),expect.objectContaining({method:"POST",body:JSON.stringify({endsAt:"2026-11-07T10:00:00.000Z",revision:"v1"})}));
});
it("asks about a missing end before saving and only reserves an hour after explicit confirmation", async () => {
 m.fetch.mockImplementation(async (_url:string, init?:RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? {saved:true} : {suggestion:message.calendarGap!.event,revision:"v1"})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 expect(m.fetch.mock.calls.filter(([,init])=>init?.method === "POST")).toHaveLength(0);
 expect(m.enqueue).not.toHaveBeenCalled();
 await userEvent.click(screen.getByRole("button",{name:"Add with tentative end"}));
 await screen.findByText("On your calendar");
 expect(JSON.parse(m.fetch.mock.calls.find(([,init])=>init?.method === "POST")![1].body)).toEqual({endsAt:"2026-11-07T09:30:00.000Z",revision:"v1",tentative:true,locale:"en"});
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("accepts files and pasted images and preserves them on failed admission with a stable retry key", async () => {
 m.enqueue.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce({id:"run",status:"queued"});
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 const input=screen.getByRole("textbox");
 const text=new File(["duration 90 minutes"],"details.txt",{type:"text/plain"});
 await userEvent.upload(document.querySelector('input[type="file"]')!,text);
 const picture=new File(["pixels"],"ticket.png",{type:"image/png"});
 fireEvent.paste(input,{clipboardData:{items:[{kind:"file",type:"image/png",getAsFile:()=>picture}]}});
 await screen.findByAltText("ticket.png");
 await userEvent.type(input,"Add it to my calendar with these details");
 fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ctrlKey: true });
 await screen.findByRole("alert");
 expect(input).toHaveValue("Add it to my calendar with these details");
 expect(screen.getByText("details.txt")).toBeInTheDocument();
 await userEvent.click(screen.getByRole("button",{name:"Send message"}));
 await waitFor(()=>expect(m.enqueue).toHaveBeenCalledTimes(2));
 expect(m.enqueue.mock.calls[0][0].clientTurnId).toBe(m.enqueue.mock.calls[1][0].clientTurnId);
 expect(m.enqueue.mock.calls[1][0].chatAttachments.map((file:any)=>file.name)).toEqual(["details.txt","ticket.png"]);
});
it("offers no generic calendar button for an informational update and keeps the composer available", async () => {
 render(<UpdateItemDetail message={{id:"news",role:"assistant",body:"Your report was accepted.",updateFinding:{id:"f",summary:"Your report was accepted.",significance:"",nextStep:"",urgent:false,sources:[]}}} conversationId="feed" />);
 await act(async()=>{});
 expect(screen.queryByRole("button",{name:"Add to calendar"})).toBeNull();
 expect(screen.getByRole("textbox",{name:"Message Alex"})).toBeEnabled();
});

it("restarts an aborted first history load immediately rather than waiting for the polling interval", async () => {
 let historyCalls=0;
 m.get.mockImplementation((path:string)=>{
  if(path.startsWith("/api/manager/updates/history")) {
   if(++historyCalls===1)return new Promise(()=>{});
   return Promise.resolve({conversationId:"feed",messages:[message],nextCursor:null,readAt:"1970-01-01"});
  }
  return Promise.resolve({conversationId:"feed",paused:false,available:true});
 });
 render(<StrictMode><UpdatesHistoryView /></StrictMode>);
 expect(await screen.findByRole("button",{name:/Your Fever ticket/})).toBeVisible();
 expect(historyCalls).toBe(2);
});

it("uses the explicitly entered local end time without posting a chat turn", async () => {
 m.fetch.mockImplementation(async (_url:string, init?:RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? {saved:true} : {suggestion:message.calendarGap!.event,revision:"v1"})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 fireEvent.change(screen.getByLabelText("End time"),{target:{value:"2026-11-07T19:00"}});
 await userEvent.click(screen.getByRole("button",{name:"Confirm and add"}));
 await screen.findByText("On your calendar");
 expect(JSON.parse(m.fetch.mock.calls.find(([,init])=>init?.method === "POST")![1].body)).toEqual({endsAt:"2026-11-07T10:00:00.000Z",revision:"v1"});
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("keeps a failed direct save retryable and reports Google sync failure after a successful save", async () => {
 let attempts=0;
 m.fetch.mockImplementation(async (_url:string, init?:RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? (++attempts===1 ? {error:"Unavailable"} : {saved:true,syncFailed:true}) : {suggestion:{...message.calendarGap!.event,endsAt:"2026-11-07T10:00:00.000Z"},revision:"v1"}),{status: init?.method === "POST" && attempts===1 ? 503 : 200}));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 await screen.findByText("Could not add the event. Check the source and try again.");
 await userEvent.click(screen.getByRole("button",{name:"Add to calendar"}));
 await screen.findByText("On your calendar");
 expect(screen.getByRole("alert")).toHaveTextContent("Saved in Albarque. Google Calendar sync failed.");
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("recognizes an already-added event without writing again", async () => {
 m.fetch.mockResolvedValue(new Response(JSON.stringify({exists:true})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await screen.findByText("On your calendar");
 expect(screen.queryByRole("button",{name:"Add to calendar"})).toBeNull();
 expect(m.fetch.mock.calls.filter(([,init])=>init?.method === "POST")).toHaveLength(0);
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("requires fresh confirmation if the source changes while the end time is being confirmed", async () => {
 let reads=0;
 m.fetch.mockImplementation(async () => new Response(JSON.stringify({suggestion:message.calendarGap!.event,revision:++reads>2 ? "v2" : "v1"})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 await userEvent.click(screen.getByRole("button",{name:"Add with tentative end"}));
 await screen.findByText("The event details changed. Please check them again.");
 expect(m.fetch.mock.calls.filter(([,init])=>init?.method === "POST")).toHaveLength(0);
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("requests source verification rather than guessing an unavailable date or time", async () => {
 m.fetch.mockImplementation(async () => new Response(JSON.stringify({suggestion:null})));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.click(await screen.findByRole("button",{name:"Add to calendar"}));
 await screen.findByText("The event date or time could not be confirmed. Check the source before adding it.");
 expect(m.fetch.mock.calls.filter(([,init])=>init?.method === "POST")).toHaveLength(0);
 expect(m.enqueue).not.toHaveBeenCalled();
});


const rideNextStep = "If you are considering USRA 2027, book a ride by November 20.";
function rideUpdate(anchorText?: string): ChatMessage {
 return {id:"ride-update",role:"assistant",body:"USRA shared rides",proactive:{eventId:"ride-event",sourceMessageId:"ride-mail",sender:"USRA",receivedAt:"2026-11-08",highlight:{kind:"attention",summary:"USRA is offering $25 shared rides.",significance:"This is an optional travel arrangement.",nextStep:rideNextStep,replyAppropriate:false,evidence:[{messageId:"ride-mail",quote:"Reservations are due November 20."}],relatedLinks:[{url:"https://urban-society.example.net/ride-registration",label:"Book your USRA ride",anchorText,placement:"nextStep",provenance:{kind:"source",sourceType:"email",sourceId:"ride-mail",sourceVersion:"v1"},verifiedAt:"2026-11-08T00:00:00Z"}]}}};
}
it("shows the next step once as prose without a repeated sentence button", async () => {
 await act(async () => { render(<UpdateItemDetail message={rideUpdate()} conversationId="feed" />); });
 expect(screen.getAllByText(rideNextStep,{exact:false})).toHaveLength(1);
 expect(screen.queryByRole("button",{name:rideNextStep})).toBeNull();
 expect(screen.getByRole("textbox",{name:"Message Alex"})).toBeEnabled();
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("links booking words directly in the message and preserves the independent email source", async () => {
 await act(async () => { render(<UpdateItemDetail message={rideUpdate("book a ride")} conversationId="feed" />); });
 const booking=screen.getByRole("link",{name:"book a ride"});
 expect(booking).toHaveAttribute("href","https://urban-society.example.net/ride-registration");
 expect(booking.closest("p")).toHaveTextContent(rideNextStep);
 expect(screen.queryByRole("link",{name:"Book your USRA ride"})).toBeNull();
 await userEvent.click(screen.getByRole("button",{name:"Original email"}));
 expect(screen.getByText("Full original email")).toBeVisible();
 expect(m.enqueue).not.toHaveBeenCalled();
});
it("keeps a useful source link in the message when its label has no matching prose", async () => {
 await act(async () => { render(<UpdateItemDetail message={rideUpdate()} conversationId="feed" />); });
 const booking=screen.getByRole("link",{name:"Book your USRA ride"});
 expect(booking.closest("p")).toHaveTextContent(rideNextStep);
 expect(booking).toHaveAttribute("target","_blank");
 expect(booking).toHaveAttribute("rel","noopener noreferrer");
 expect(booking).toHaveAttribute("referrerpolicy","no-referrer");
});

it("retains a concrete review action without duplicating the next-step prose", async () => {
 m.fetch.mockResolvedValue(new Response(JSON.stringify({actions:[{kind:"task",state:"review",title:"Reserve the ride"}]})));
 await act(async () => { render(<UpdateItemDetail message={rideUpdate("book a ride")} conversationId="feed" />); });
 await userEvent.click(await screen.findByRole("button",{name:"Add to to-dos"}));
 expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({replyToMessageId:"ride-update",userMessage:"Add to to-dos: Reserve the ride"}));
 expect(screen.queryByRole("button",{name:rideNextStep})).toBeNull();
});

it("opens one chronological event conversation with original, reply, development and individual sources",async()=>{
 const first={...message,id:"first",body:"The ICC session is at the lounge.",createdAt:"2026-11-09T09:00:00Z"};
 const latest={...message,id:"latest",body:"The ICC session has moved to Room 302.",createdAt:"2026-11-09T11:20:00Z",calendarGap:{...message.calendarGap!,sourceId:"correction",sourceTitle:"Venue correction"},updateThread:{rootId:"first",messageIds:["first","latest"],unreadCount:1,updateCount:1,read:false,firstUnreadId:"latest"}};
 const reply={id:"reply",role:"user",body:"I plan to attend.",createdAt:"2026-11-09T10:00:00Z",replyTo:{messageId:"first",preview:""}};
 m.get.mockResolvedValue({messages:[first,reply,latest]});
 render(<UpdateItemDetail message={latest} conversationId="feed" />);
 await screen.findByText("I plan to attend.");
 const log=screen.getByRole("log");
 expect(log.textContent!.indexOf(first.body)).toBeLessThan(log.textContent!.indexOf(reply.body));
 expect(log.textContent!.indexOf(reply.body)).toBeLessThan(log.textContent!.indexOf(latest.body));
 expect(screen.getByText("New updates")).toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Venue correction"})).toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Original email"})).toBeInTheDocument();
 expect(document.querySelectorAll(".om-update-thread-change")).toHaveLength(1);
});

it("opens the same calendar proposal rather than starting an independent calendar save",async()=>{
 m.sharedActions=[{id:"proposal:packet:mutation",proposalId:"packet",mutationId:"mutation",title:"Candlelight",kind:"calendar",state:"review",sourceIds:["email"]}];
 render(<UpdateItemDetail message={message} conversationId="feed"/>);
 expect(await screen.findByText("Awaiting review")).toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Add to calendar"})).not.toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Review calendar proposal"})).toBeInTheDocument();
 expect(m.fetch.mock.calls.some(([url])=>String(url).includes("ticket-calendar"))).toBe(false);
 expect(m.enqueue).not.toHaveBeenCalled();
});
it.each(["saved","dismissed"] as const)("reflects an action handled in Needs Action after refresh: %s",async state=>{
 m.sharedActions=[{id:"action",proposalId:"packet",title:"Candlelight",kind:"calendar",state:"review",sourceIds:["email"]}];
 render(<UpdateItemDetail message={message} conversationId="feed"/>);
 await screen.findByText("Awaiting review");
 m.sharedActions=[{...m.sharedActions[0],state}];
 act(()=>window.dispatchEvent(new Event("contextual-review-changed")));
 expect(await screen.findByText(state==="saved"?"Added to calendar":"Proposal dismissed")).toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Review calendar proposal"})).not.toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Add to calendar"})).not.toBeInTheDocument();
});
it("hides the news alone and retains its pending action",async()=>{
 m.sharedActions=[{id:"action",proposalId:"packet",title:"Candlelight",kind:"calendar",state:"review",sourceIds:["email"]}];
 m.fetch.mockResolvedValue(new Response(JSON.stringify({hidden:true})));
 render(<UpdateItemDetail message={message} conversationId="feed"/>);
 await screen.findByText("Awaiting review");
 await userEvent.click(screen.getByRole("button",{name:"Hide update from Today"}));
 expect(await screen.findByText("Hidden from Today; linked actions remain unchanged.")).toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Review calendar proposal"})).toBeInTheDocument();
 const writes=m.fetch.mock.calls.filter(([,init])=>init?.method==="POST");
 expect(writes).toHaveLength(1);expect(writes[0][0]).toBe("/api/manager/updates/hide-news");
 expect(m.enqueue).not.toHaveBeenCalled();
});

it("leads a duplicate review with the prepared event and opens the composer only for revision",async()=>{
 const comparison:any={events:[{id:"a",title:"Jason Mraz concert",startsAt:"2026-11-10T19:00:00+09:00",endsAt:"2026-11-10T21:30:00+09:00",location:"Tokyo Garden Theater",notes:"Section: SS Reserve",canEdit:true,canDelete:true},{id:"b",title:"Jason Mraz",allDay:true,startsAt:"2026-11-10",notes:"Original email",canDelete:true}],retainedId:"a",warnings:[]};
 m.fetch.mockResolvedValue(new Response(JSON.stringify({comparison,revision:"v1",dismissed:false,previewKey:"merge-preview:v1:"+"a".repeat(64),previewRevision:"digest",preview:{title:"Jason Mraz",retainedId:"a",startsAt:comparison.events[0].startsAt,endsAt:comparison.events[0].endsAt,location:"Tokyo Garden Theater",details:[{kind:"seat",text:"SS Reserve",sourceId:"a",quote:"Section: SS Reserve"}],notes:"SS Reserve",links:[],reminders:{minutes:30},removedIds:["b"]}})));
 render(<UpdateItemDetail message={{id:"duplicate",role:"assistant",body:"Old lengthy duplicate explanation",updateFinding:{id:"finding",summary:"Old lengthy duplicate explanation",nextStep:"Old generic advice",significance:"Repeated warnings",urgent:false,sources:[],calendarComparison:comparison}}} conversationId="feed"/>);
 expect(await screen.findByRole("button",{name:"Combine into one event"})).toBeEnabled();expect(screen.queryByRole("textbox")).toBeNull();expect(screen.queryByText("Old lengthy duplicate explanation")).toBeNull();
 await userEvent.click(screen.getByRole("button",{name:"Revise"}));expect(screen.getByRole("textbox",{name:"Message Alex"})).toHaveValue("Please revise the proposed combined event. I want to change: ");expect(m.enqueue).not.toHaveBeenCalled();
});
function completionFixture() {
 const comparison:any={events:[{id:"a",title:"Concert",startsAt:"2026-11-10T19:00:00+09:00",notes:"Seat A",canEdit:true,canDelete:true},{id:"b",title:"Concert",startsAt:"2026-11-10",allDay:true,notes:"",canDelete:true}],retainedId:"a",warnings:[]};
 const review={comparison,revision:"v1",previewKey:"merge-preview:v1:"+"a".repeat(64),previewRevision:"digest",preview:{title:"Concert",retainedId:"a",startsAt:comparison.events[0].startsAt,allDay:false,details:[],notes:"Seat A",links:[],removedIds:["b"]}};
 const item:ChatMessage={id:"duplicate",role:"assistant",body:"Duplicate concert",updateFinding:{id:"finding",summary:"Duplicate concert",nextStep:"",significance:"",urgent:false,sources:[],calendarComparison:comparison}};
 return {review,item};
}
it.each([["color_applied","Apply scheme color","Scheme color applied."],["color_kept","Keep existing color","Existing color kept."]])("routes a %s color review to approval instead of merging",async(status,button,body)=>{
 const {item,review}=completionFixture(),close=vi.fn();
 const comparison:any={...review.comparison,kind:"color",suggestedCategory:"Personal & leisure",suggestedColorId:"3",matchedKeyword:"concert",events:[{...review.comparison.events[0],colorId:"10"}]};
 item.updateFinding!.calendarComparison=comparison;
 m.fetch.mockImplementation(async(_url:string,init?:RequestInit)=>Response.json(init?.method==="POST"?{status}:{comparison,revision:"color-revision",dismissed:false}));
 render(<UpdateItemDetail message={item} conversationId="feed" onClose={close}/>);
 await userEvent.click(await screen.findByRole("button",{name:button}));
 await waitFor(()=>expect(close).toHaveBeenCalledTimes(1));
 expect(m.toast).toHaveBeenCalledExactlyOnceWith({tone:"success",durationMs:4000,body});
 expect(screen.queryByRole("button",{name:"Combine into one event"})).toBeNull();
});
it.each([
 ["completed","Combine into one event","Combined into one event."],
 ["kept_both","Keep both","Both events will stay."],
])("closes the review with one toast after confirmed %s",async(status,button,body)=>{
 const {review,item}=completionFixture(),close=vi.fn();
 m.fetch.mockImplementation(async(_url:string,init?:RequestInit)=>Response.json(JSON.parse(String(init?.body)).action==="prepare"?review:{status}));
 render(<UpdateItemDetail message={item} conversationId="feed" onClose={close}/>);
 await screen.findByRole("button",{name:"Combine into one event"});
 expect(close).not.toHaveBeenCalled();expect(m.toast).not.toHaveBeenCalled();
 await userEvent.click(screen.getByRole("button",{name:button}));
 await waitFor(()=>expect(close).toHaveBeenCalledTimes(1));
 expect(m.toast).toHaveBeenCalledExactlyOnceWith({tone:"success",durationMs:4000,body});
});
it.each(["partial","unverified","running","conflict"])("keeps %s cleanup open without a success toast",async status=>{
 const {review,item}=completionFixture(),close=vi.fn();
 m.fetch.mockImplementation(async(_url:string,init?:RequestInit)=>JSON.parse(String(init?.body)).action==="prepare"?Response.json(review):Response.json({status},{status:status==="conflict"?409:200}));
 render(<UpdateItemDetail message={item} conversationId="feed" onClose={close}/>);
 await userEvent.click(await screen.findByRole("button",{name:"Combine into one event"}));
 await screen.findByRole("alert");expect(close).not.toHaveBeenCalled();expect(m.toast).not.toHaveBeenCalled();
});
it("shows the submitted message immediately while admission and history are delayed", async () => {
 let accept!: (run: unknown) => void;
 m.enqueue.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.type(screen.getByRole("textbox"), "Both events are in the same building");
 await userEvent.click(screen.getByRole("button", {name:"Send message"}));
 expect(within(screen.getByRole("log")).getByText("Both events are in the same building")).toBeVisible();
 expect(screen.getByRole("status")).toHaveTextContent("chatActivitySubmitting");
 await act(async () => accept({id:"run",status:"queued"}));
 expect(within(screen.getByRole("log")).getAllByText("Both events are in the same building")).toHaveLength(1);
});

it("loads a persisted reply while the background run is still running", async () => {
 vi.useFakeTimers();
 try {
  m.runs = [{id:"run",conversationId:"feed",status:"running",clientTurnId:"turn",updatedAt:"2026-11-09T00:00:00Z",retryable:false}];
  m.get.mockResolvedValueOnce({messages:[message]}).mockResolvedValue({messages:[message,{id:"reply",role:"assistant",body:"There is no travel concern."}]});
  render(<UpdateItemDetail message={message} conversationId="feed" />);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByText("There is no travel concern.")).toBeVisible();
 } finally { vi.useRealTimers(); }
});
it("reconciles the optimistic turn by run identity and preserves a new draft typed during admission", async () => {
 let accept!: (run: unknown) => void;
 m.enqueue.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
 const view=render(<UpdateItemDetail message={message} conversationId="feed" />);
 const input=screen.getByRole("textbox");
 await userEvent.type(input,"Same building");
 await userEvent.click(screen.getByRole("button",{name:"Send message"}));
 fireEvent.change(input,{target:{value:"A new unsent thought"}});
 const turn=m.enqueue.mock.calls[0][0].clientTurnId;
 m.runs=[{id:"run",conversationId:"feed",clientTurnId:turn,status:"running",updatedAt:"2026-11-09T00:00:00Z",retryable:false}];
 m.get.mockResolvedValue({messages:[message,{id:"saved",role:"user",body:"Same building",chatRunId:"run"}]});
 await act(async()=>{accept(m.runs[0]);});
 view.rerender(<UpdateItemDetail message={message} conversationId="feed" />);
 await waitFor(()=>expect(document.getElementById("update-thread-message-saved")).toBeInTheDocument());
 expect(within(screen.getByRole("log")).getAllByText("Same building")).toHaveLength(1);
 expect(input).toHaveValue("A new unsent thought");
});

it("removes an unconfirmed turn after admission failure without losing its retry ID or draft", async () => {
 m.enqueue.mockRejectedValueOnce(new Error("Unavailable"));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await userEvent.type(screen.getByRole("textbox"),"Same building");
 await userEvent.click(screen.getByRole("button",{name:"Send message"}));
 await screen.findByText("Unavailable");
 expect(within(screen.getByRole("log")).queryByText("Same building")).toBeNull();
 expect(screen.getByRole("textbox")).toHaveValue("Same building");
 await userEvent.click(screen.getByRole("button",{name:"Send message"}));
 expect(m.enqueue.mock.calls[0][0].clientTurnId).toBe(m.enqueue.mock.calls[1][0].clientTurnId);
 expect(within(screen.getByRole("log")).getAllByText("Same building")).toHaveLength(1);
});

it("recovers a failed history refresh and stops polling after unmount", async () => {
 vi.useFakeTimers();
 try {
  m.runs=[{id:"run",conversationId:"feed",status:"running",clientTurnId:"turn",updatedAt:"2026-11-09T00:00:00Z",retryable:false}];
  m.get.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({messages:[message,{id:"reply",role:"assistant",body:"Recovered reply"}]});
  const view=render(<UpdateItemDetail message={message} conversationId="feed" />);
  await act(async()=>{});
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000);});
  expect(screen.getByText("Recovered reply")).toBeVisible();
  expect(screen.queryByText("errorLoadHistory")).toBeNull();
  view.unmount();
  const calls=m.get.mock.calls.length;
  await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
  expect(m.get).toHaveBeenCalledTimes(calls);
 } finally { vi.useRealTimers(); }
});
it("shows the current phase instead of only a generic background message", async () => {
 m.runs=[{id:"run",conversationId:"feed",status:"running",clientTurnId:"turn",activity:"memory",updatedAt:"2026-11-09T00:00:00Z",retryable:false}];
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await act(async()=>{});
 expect(screen.getByRole("status")).toHaveTextContent("chatActivityMemory");
});

it("opens a standalone request with the same source-return and review-only chat contract",async()=>{
 const seed:ChatMessage={id:"review-seed",role:"assistant",body:"Please review this request.",todayReview:{kind:"email",id:"owned-email",sourceIds:["owned-email"]},
 citations:[{id:"owned-email",label:"Original source",sourceType:"email",excerpt:"Request",capturedAt:"2026-11-10"}]};
 render(<UpdateItemDetail message={seed} conversationId="review-conversation" standalone reviewOnly/>);
 expect(screen.getByText("Please review this request.")).toBeInTheDocument();
 await waitFor(()=>expect(m.get).toHaveBeenCalledWith("/api/manager/conversations/review-conversation",undefined,expect.anything()));
 expect(screen.queryByRole("button",{name:"Hide update from Today"})).not.toBeInTheDocument();
 const input=screen.getByRole("textbox",{name:"Message Alex"});
 await userEvent.type(input,"Can you explain the request?");
 await userEvent.click(screen.getByRole("button",{name:"Original source"}));
 await userEvent.click(screen.getByRole("button",{name:"Toggle details"}));
 await userEvent.click(screen.getByRole("button",{name:"Back to Alex"}));
 expect(input).toHaveValue("Can you explain the request?");
 await userEvent.click(screen.getByRole("button",{name:"Send message"}));
 expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({conversationId:"review-conversation",replyToMessageId:"review-seed",reviewOnly:true,userMessage:"Can you explain the request?"}));
 expect(m.fetch.mock.calls.some(([url,init])=>String(url)==="/api/manager/updates"&&init?.method==="PATCH")).toBe(false);
});

it("marks the original Update read in a shared standalone conversation without waiting for history", async()=>{
 m.get.mockImplementation(()=>new Promise(()=>{}));
 const changed=vi.fn();window.addEventListener("albarque:updates-changed",changed);
 try {
  render(<UpdateItemDetail message={{id:"seed",role:"assistant",body:"Existing email conversation"}} conversationId="shared-email" standalone readMessageId="original-update" />);
  await waitFor(()=>expect(m.send).toHaveBeenCalledWith("/api/manager/updates","PATCH",{action:"read",messageId:"original-update"},expect.any(String)));
  await waitFor(()=>expect(changed).toHaveBeenCalled());
 } finally {window.removeEventListener("albarque:updates-changed",changed);}
});
it("marks a displayed publication read even when history is unavailable",async()=>{
 m.get.mockRejectedValue(new Error("history offline"));
 render(<UpdateItemDetail message={message} conversationId="feed" />);
 await waitFor(()=>expect(m.send).toHaveBeenCalledWith("/api/manager/updates","PATCH",{action:"read",messageId:message.id},expect.any(String)));
});
it("retries failed read persistence on reconnect without falsely announcing success",async()=>{
 m.send.mockRejectedValueOnce(new Error("offline"));
 const changed=vi.fn();window.addEventListener("albarque:updates-changed",changed);
 try {
  render(<StrictMode><UpdateItemDetail message={message} conversationId="feed" /></StrictMode>);
  await waitFor(()=>expect(m.send).toHaveBeenCalledTimes(1));
  expect(changed).not.toHaveBeenCalled();
  await act(async()=>{window.dispatchEvent(new Event("online"));});
  await waitFor(()=>expect(m.send).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
 } finally {window.removeEventListener("albarque:updates-changed",changed);}
});
it("does not mark an ordinary standalone email seed as an Update",async()=>{
 render(<UpdateItemDetail message={{id:"seed",role:"assistant",body:"Email review"}} conversationId="email-review" standalone />);
 await act(async()=>{});
 expect(m.send).not.toHaveBeenCalled();
});

it("keeps the latest note in place, folds older updates and groups cited emails and files", async () => {
 const earlier: ChatMessage = { ...message, id: "earlier", body: "Your interview is tomorrow." };
 const summary = "**You sent the revised report.** Give the office time to reply.";
 const current: ChatMessage = {
   id: "latest", role: "assistant", body: summary,
   updateFinding: { id: "finding", summary, significance: "Receipt is unconfirmed.", nextStep: "", urgent: false, sources: [
     { type: "email", id: "reminder", title: "Research report", receivedAt: "2026-11-10T02:00:00Z",
       version: "1", body: "The office flagged the missing report.", quotes: ["The office flagged the missing report."], links: [] },
     { type: "email", id: "sent", title: "Re: Research report", receivedAt: "2026-11-11T02:00:00Z",
       version: "1", body: "You sent the revised PDF.", quotes: ["You sent the revised PDF."], links: [],
       attachments: [{attachmentId: "report", filename: "revised.pdf"}] },
     { type: "email", id: "uncited", title: "Unrelated newsletter", version: "1", body: "Newsletter", links: [],
       attachments: [{attachmentId: "coupon", filename: "coupon.pdf"}] },
   ] },
 };
 m.get.mockResolvedValue({ messages: [earlier, current] });
 const view = render(<UpdateItemDetail message={current} conversationId="" latestFirst opening={{failed:false,retry:vi.fn()}} />);
 const summaryText = screen.getByText("You sent the revised report.");
 const note = summaryText.closest("article");
 expect(summaryText.tagName).toBe("STRONG");
 expect(screen.getByRole("textbox", {name:"Message Alex"})).toBeDisabled();
 expect(screen.getByRole("link", {name:"revised.pdf"})).toHaveAttribute("href","/api/email/messages/sent/attachments/report");
 expect(screen.queryByText("coupon.pdf")).not.toBeInTheDocument();
 await userEvent.click(screen.getByText("2 source emails"));
 expect(screen.getAllByRole("heading", {name:"Research report"})).toHaveLength(1);
 expect(screen.getByRole("button", {name:/Nov 11.*You sent the revised PDF/})).toBeEnabled();

 view.rerender(<UpdateItemDetail message={current} conversationId="feed" latestFirst />);
 expect(screen.getByText("You sent the revised report.").closest("article")).toBe(note);
 const history = await screen.findByText("Earlier updates");
 expect(history.closest("details")).not.toHaveAttribute("open");
 await userEvent.click(history);
 expect(history.closest("details")).toHaveAttribute("open");
 await userEvent.click(screen.getByRole("button", {name:/You sent the revised PDF/}));
 expect(screen.getByText("Full original email")).toBeVisible();
 await userEvent.click(screen.getByRole("button", {name:"Back to Alex"}));
 expect(screen.getByText("You sent the revised report.").closest("article")).toBe(note);
 expect(screen.getByRole("textbox", {name:"Message Alex"})).toBeEnabled();
});

it("shows the one document the email action calls for and keeps signature images in the source", async () => {
 const request: ChatMessage = {id:"contract",role:"assistant",body:"Review the attached contract form."};
 render(<UpdateItemDetail message={request} conversationId="" latestFirst opening={{failed:false,retry:vi.fn()}}
  itemSources={[{id:"email",title:"Contract amendment"}]} readerMessages={[{
   id:"email",subject:"Contract amendment",attachments:[
    {id:"form",filename:"contract.xlsx",contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
    {id:"signature",filename:"image001.png",contentType:"image/png",contentId:"signature"},
   ],
  } as import("@/lib/types").InboxMessageListItem]} />);
 expect(screen.getByRole("link",{name:"contract.xlsx"})).toHaveAttribute("href","/api/email/messages/email/attachments/form");
 expect(screen.queryByText("image001.png")).not.toBeInTheDocument();
 await userEvent.click(screen.getByText("1 source email"));
 expect(screen.getByRole("heading",{name:"Contract amendment"})).toBeVisible();
});

it("does not flash linked-action loading for a quick check and reports a slow check", async () => {
  vi.stubGlobal("fetch", (url: string) => url.startsWith("/api/manager/updates/action-state?")
    ? new Promise<Response>(() => {}) : m.fetch(url));
  render(<UpdateItemDetail message={message} conversationId="feed" />);
  expect(screen.queryByText("Checking linked actions…")).toBeNull();
  expect(await screen.findByText("Checking linked actions…", {}, { timeout: 1500 })).toBeVisible();
});

it("shows conflict significance inline and hides unrelated proposal badges on calendarReview cards", async () => {
  m.sharedActions = [
    { id: "dismissed-task", proposalId: "p1", title: "Old dismissed proposal", kind: "task", state: "dismissed", sourceIds: ["email"] },
    { id: "saved-note", proposalId: "p2", title: "Saved note", kind: "knowledge", state: "saved", sourceIds: ["email"], object: { objectType: "note", objectId: "n1" } },
    { id: "review-task", proposalId: "p3", title: "Unrelated task", kind: "task", state: "review", sourceIds: ["email"] },
  ];
  const conflict: ChatMessage = {
    id: "conflict",
    role: "assistant",
    body: "Review the Dec 10 Prescott seminar entry.",
    updateFinding: {
      id: "finding",
      summary: "Review the Dec 10 Prescott seminar entry.",
      significance: "Your calendar lists Prescott seminar on Dec 10, 10:40–12:20, while Clara Prescott's email says John Gerring's talk may move to Dec 11.",
      nextStep: "Confirm whether the Dec 10 meeting is canceled once the talk date is finalized.",
      urgent: false,
      sources: [{ type: "email", id: "email", title: "Schedule for Joint Seminar", version: "v1", body: "Talk may move to Dec 11.", quotes: ["Talk may move to Dec 11."], links: [] }],
      calendarReview: { key: "prescott" },
    },
  };
  render(<UpdateItemDetail message={conflict} conversationId="feed" latestFirst />);
  await act(async () => {});
  expect(screen.getByText(/Your calendar lists Prescott seminar on Dec 10/)).toBeVisible();
  expect(screen.queryByText("Details")).not.toBeInTheDocument();
  expect(screen.queryByText("Proposal dismissed")).not.toBeInTheDocument();
  expect(screen.queryByText("Action completed")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "View saved item" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Review proposal" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Hide update from Today" })).toBeVisible();
});
