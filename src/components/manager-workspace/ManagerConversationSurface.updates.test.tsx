import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManagerConversationSurface } from "./ManagerConversationSurface";
import type { ChatMessage } from "@/lib/types";
import { installNativeDialog } from "../../../tests/utils/native-dialog";
let restoreDialog: () => void;
beforeEach(() => { restoreDialog = installNativeDialog(); });
afterEach(() => { cleanup(); restoreDialog(); });
// These guarantees now belong to the real history -> item-detail flow. Do not
// mount the unreachable legacy Updates chat or mock the detail under test.
const m = vi.hoisted(() => ({ history: vi.fn(), getUpdates: vi.fn(), patch: vi.fn(), enqueue: vi.fn(), retry: vi.fn(), routines: vi.fn(), t: (key: string) => key, runs: [] as import("@/lib/manager-chat-runs").ManagerChatRun[], health: undefined as any, messages: [] as ChatMessage[], thread: [] as ChatMessage[], actions: [] as Array<Record<string, unknown>> }));
vi.mock("next-intl", () => ({ useLocale: () => "en", useTranslations: () => m.t }));
vi.mock("next/dynamic", async () => { const React = await import("react"); return { default: (loader: () => Promise<React.ComponentType<any>>) => { const Component = React.lazy(async () => ({ default: await loader() })); return (props: any) => <React.Suspense fallback={<p>Loading detail</p>}><Component {...props}/></React.Suspense>; } }; });
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ userId: "owner", assistantName: "Manager", workspace: {}, updateWorkspaceState: vi.fn() }) }));
vi.mock("./use-manager-chat-runs", () => ({ useManagerChatRuns: () => ({ runs: m.runs, enqueue: m.enqueue, retry: m.retry, refreshFailed: false }) }));
vi.mock("./use-shared-update-actions", () => ({ useSharedUpdateActions: () => ({ actions: [], ready: true, hiddenMessageIds: [], error: false, refresh: vi.fn() }) }));
vi.mock("@/lib/api/manager", async original => ({ ...await original<typeof import("@/lib/api/manager")>(), getUpdatesHistory: m.history, getUpdates: m.getUpdates, patchUpdates: m.patch, listManagerRoutines: m.routines }));
const message: ChatMessage = { id: "old-highlight", role: "assistant", body: "Sign the TA form.", createdAt: "2026-10-14T01:00:00Z", proactive: { eventId: "event", sourceMessageId: "mail", sender: "Office", receivedAt: "2026-10-14", highlight: { kind: "attention", summary: "Sign the TA form.", significance: "Your employment paperwork.", nextStep: "Return it to the office.", replyAppropriate: true, evidence: [] } } };
const failedRun = { id: "failed-run", conversationId: "updates", clientTurnId: "saved-turn", status: "failed" as const, updatedAt: "2026-11-03T01:00:00Z", error: "unavailable", retryable: true };
beforeEach(() => {
 vi.clearAllMocks(); sessionStorage.clear(); m.runs=[]; m.health=undefined; m.messages=[message]; m.thread=[]; m.actions=[];
 m.history.mockImplementation(async () => ({ conversationId:"updates", messages:m.messages, nextCursor:null, readAt:"2026-10-13T00:00:00Z" }));
 m.getUpdates.mockImplementation(async () => ({ conversationId:"updates", available:true, paused:false, unread:1, dismissedEventIds:[], health:m.health }));
 m.patch.mockImplementation(async () => ({ conversationId:"updates", available:true, paused:false, unread:0, dismissedEventIds:[], health:m.health }));
 m.enqueue.mockResolvedValue({ id:"run", conversationId:"updates", clientTurnId:"new", status:"queued", updatedAt:"2026-11-10", retryable:false });
 m.retry.mockResolvedValue(undefined);
 vi.stubGlobal("fetch",vi.fn(async (url: string) => Response.json(url.startsWith("/api/manager/updates/history?message=") ? {messages:[m.messages.find(row=>row.id===new URL(url,"https://fixture").searchParams.get("message")),...m.thread].filter(Boolean)} : {actions:m.actions,hiddenMessageIds:[]})));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function open(detail=true) {
 const view=render(<ManagerConversationSurface updatesOnly/>);
 const card=await screen.findByRole("button",{name:/Sign the TA form/});
 if(detail){fireEvent.click(card);await screen.findByRole("textbox",{name:"Message Manager"});await waitFor(()=>expect(m.patch).toHaveBeenCalledWith({action:"read",messageId:message.id}));}
 return view;
}
function send(){fireEvent.click(screen.getByRole("button",{name:"Send message"}));}
function withFailedRun(){m.runs=[failedRun];m.thread=[{id:"saved-question",role:"user",body:"Saved question",clientTurnId:"saved-turn"}];}
it("preserves typed text when opening the exact update and clears it only after success",async()=>{
 await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Explain what I need to do"}});send();
 await waitFor(()=>expect(m.enqueue).toHaveBeenCalledOnce());expect(m.enqueue.mock.calls[0][0]).toMatchObject({conversationId:"updates",replyToMessageId:message.id,userMessage:"Explain what I need to do"});await waitFor(()=>expect(screen.getByRole("textbox")).toHaveValue(""));
});
it("retains the reply identity and question on failed submission",async()=>{
 m.enqueue.mockRejectedValue(new Error("Temporarily unavailable"));await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Explain this"}});send();await screen.findByText("Temporarily unavailable");const first=m.enqueue.mock.calls[0][0];expect(screen.getByRole("textbox")).toHaveValue("Explain this");send();await waitFor(()=>expect(m.enqueue).toHaveBeenCalledTimes(2));expect(m.enqueue.mock.calls[1][0]).toMatchObject({clientTurnId:first.clientTurnId,replyToMessageId:message.id});
});
it("retains event-specific draft actions and composer text without sending a question",async()=>{
 m.actions=[{id:"draft",kind:"reply",state:"review",title:"TA form reply"}];
 await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Unfinished question"}});
 expect(m.enqueue).not.toHaveBeenCalled();fireEvent.click(await screen.findByRole("button",{name:"Draft a reply"}));
 await waitFor(()=>expect(m.enqueue).toHaveBeenCalledOnce());
 expect(m.enqueue.mock.calls[0][0]).toMatchObject({replyToMessageId:message.id,userMessage:"Draft a reply: TA form reply\nAdditional details: Unfinished question"});
 await waitFor(()=>expect(screen.getByRole("textbox")).toHaveValue("Unfinished question"));
 expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).includes("events/event/actions"))).toBe(true);
});it("uses a new request ID when an unchanged question targets a different update",async()=>{
 m.enqueue.mockRejectedValue(new Error("Temporary failure"));await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Explain this"}});send();await screen.findByText("Temporary failure");const first=m.enqueue.mock.calls[0][0];fireEvent.click(screen.getByRole("button",{name:"Close"}));
 m.messages=[{...message,id:"second",body:"Second update",proactive:{...message.proactive!,eventId:"second",highlight:{...message.proactive!.highlight!,summary:"Second update"}}}];await act(async()=>window.dispatchEvent(new Event("albarque:updates-changed")));fireEvent.click(await screen.findByRole("button",{name:/Second update/}));await screen.findByRole("textbox");fireEvent.change(screen.getByRole("textbox"),{target:{value:"Explain this"}});send();await waitFor(()=>expect(m.enqueue).toHaveBeenCalledTimes(2));expect(m.enqueue.mock.calls[1][0].clientTurnId).not.toBe(first.clientTurnId);expect(m.enqueue.mock.calls[1][0].replyToMessageId).toBe("second");
});
it("keeps grouped security evidence separate and replies to the exact selected notice",async()=>{
 const security=(id:string):ChatMessage=>({...message,id,proactive:{...message.proactive!,eventId:id,highlight:{...message.proactive!.highlight!,topic:"security",summary:id}}});m.messages=[security("Cloudflare update"),security("More Contact deadline")];render(<ManagerConversationSurface updatesOnly/>);await screen.findByRole("button",{name:/Cloudflare update/});fireEvent.click(screen.getByRole("button",{name:/More Contact deadline/}));await screen.findByRole("textbox");fireEvent.change(screen.getByRole("textbox"),{target:{value:"Explain the deadline"}});send();await waitFor(()=>expect(m.enqueue).toHaveBeenCalled());expect(m.enqueue.mock.calls[0][0].replyToMessageId).toBe("More Contact deadline");expect(screen.getByRole("button",{name:/Cloudflare update/})).toBeInTheDocument();
});
it("shows incomplete processing independently of saved successful highlights",async()=>{m.health={state:"error",reason:"assessment_failed"};await open(false);expect(await screen.findByText("updates.processingIncomplete")).toBeVisible();expect(screen.getByRole("button",{name:/Sign the TA form/})).toBeVisible();});
it("closes notices independently without removing saved messages or drafts",async()=>{
 withFailedRun();m.health={state:"error",reason:"assessment_failed"};await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Unfinished question"}});fireEvent.click(await screen.findByRole("button",{name:"closeRequestNotice"}));expect(screen.queryByText("backgroundFailed")).toBeNull();fireEvent.click(screen.getByRole("button",{name:"updates.closeProcessingNotice"}));expect(screen.queryByText("updates.processingIncomplete")).toBeNull();expect(screen.getByRole("textbox")).toHaveValue("Unfinished question");expect(screen.getByText("Saved question")).toBeVisible();expect(m.retry).not.toHaveBeenCalled();
});
it("resends the saved run once without submitting the current composer draft",async()=>{
 withFailedRun();let finish!:()=>void;m.retry.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Different unfinished message"}});fireEvent.click(await screen.findByRole("button",{name:"resendRequest"}));expect(m.retry).toHaveBeenCalledExactlyOnceWith("failed-run");expect(screen.getByText("resendingRequest")).toBeVisible();expect(screen.queryByRole("button",{name:"resendRequest"})).toBeNull();expect(m.enqueue).not.toHaveBeenCalled();expect(screen.getByRole("textbox")).toHaveValue("Different unfinished message");await act(async()=>finish());
});
it("shows retry failure again and never offers resend for an uncertain execution",async()=>{
 withFailedRun();m.retry.mockRejectedValue(new Error("Cannot retry"));await open();fireEvent.click(await screen.findByRole("button",{name:"resendRequest"}));expect(await screen.findByText("backgroundFailed")).toBeVisible();cleanup();m.runs=[{...failedRun,status:"interrupted",retryable:false}];await open();expect(await screen.findByText("backgroundInterrupted")).toBeVisible();expect(screen.queryByRole("button",{name:"resendRequest"})).toBeNull();
});
it("keeps a dismissed run hidden on refresh but surfaces a newer failure",async()=>{
 withFailedRun();const view=await open();fireEvent.click(await screen.findByRole("button",{name:"closeRequestNotice"}));view.rerender(<ManagerConversationSurface updatesOnly/>);expect(screen.queryByText("backgroundFailed")).toBeNull();m.runs=[{...failedRun,updatedAt:"2026-11-03T02:00:00Z"}];view.rerender(<ManagerConversationSurface updatesOnly/>);expect(await screen.findByText("backgroundFailed")).toBeVisible();
});
it("checks Updates status and links to Inbox without claiming a continuing failure is fixed",async()=>{
 m.health={state:"error",reason:"assessment_failed"};await open(false);expect(await screen.findByRole("link",{name:"updates.reviewInbox"})).toHaveAttribute("href","/inbox");const initial=m.getUpdates.mock.calls.length;fireEvent.click(screen.getByRole("button",{name:"updates.checkAgain"}));await waitFor(()=>expect(m.getUpdates).toHaveBeenCalledTimes(initial+1));expect(screen.getByText("updates.processingIncomplete")).toBeVisible();await waitFor(()=>expect(screen.getByRole("button",{name:"updates.checkAgain"})).toBeEnabled());m.health={state:"watching"};fireEvent.click(screen.getByRole("button",{name:"updates.checkAgain"}));await waitFor(()=>expect(screen.queryByText("updates.processingIncomplete")).toBeNull());
});
it("explains paused recovery and reports failed status checks",async()=>{m.health={state:"paused"};await open(false);expect(await screen.findByText("updates.adminRecovery")).toBeVisible();m.getUpdates.mockRejectedValue(new Error("Offline"));fireEvent.click(screen.getByRole("button",{name:"updates.checkAgain"}));expect(await screen.findByRole("alert")).toHaveTextContent("updates.checkFailed");expect(screen.getByText("updates.processingPaused")).toBeVisible();});
it("keeps a dismissed processing notice closed on polling and shows a different failed event",async()=>{
 m.health={state:"error",reason:"assessment_failed",failedEventId:"first"};await open(false);fireEvent.click(await screen.findByRole("button",{name:"updates.closeProcessingNotice"}));await act(async()=>document.dispatchEvent(new Event("visibilitychange")));expect(screen.queryByText("updates.processingIncomplete")).toBeNull();m.health={state:"error",reason:"assessment_failed",failedEventId:"second"};await act(async()=>document.dispatchEvent(new Event("visibilitychange")));expect(screen.getByText("updates.processingIncomplete")).toBeVisible();
});
it("renders Updates while the unrelated scheduled briefings request is pending",async()=>{m.routines.mockImplementation(()=>new Promise(()=>{}));await open(false);expect(screen.getByRole("button",{name:/Sign the TA form/})).toBeVisible();expect(m.routines).not.toHaveBeenCalled();});
it("renders Updates when loading scheduled briefings fails",async()=>{m.routines.mockRejectedValue(new Error("Briefings unavailable"));await open(false);expect(screen.getByRole("button",{name:/Sign the TA form/})).toBeVisible();expect(m.routines).not.toHaveBeenCalled();});
it("keeps the item draft when the detail is closed and reopened",async()=>{
 await open();fireEvent.change(screen.getByRole("textbox"),{target:{value:"Saved private draft"}});fireEvent.click(screen.getByRole("button",{name:"Close"}));fireEvent.click(screen.getByRole("button",{name:/Sign the TA form/}));await screen.findByRole("textbox");expect(screen.getByRole("textbox")).toHaveValue("Saved private draft");expect(m.enqueue).not.toHaveBeenCalled();
});
it("reports malformed history as a retryable load error instead of throwing during render",async()=>{
 m.history.mockResolvedValue({conversationId:"updates"});render(<ManagerConversationSurface updatesOnly/>);expect(await screen.findByRole("alert")).toHaveTextContent("Could not load Activity history.");expect(screen.getByRole("button",{name:"Retry"})).toBeEnabled();
});
it("never offers another update's failed run as this thread's retry",async()=>{
 m.runs=[failedRun];await open();expect(screen.queryByRole("button",{name:"resendRequest"})).toBeNull();expect(m.retry).not.toHaveBeenCalled();
});
it("does not let a delayed health response undo a newly saved monitoring preference",async()=>{
 m.health={state:"error",reason:"assessment_failed"};await open(false);
 let finish!: (value: unknown) => void;
 m.getUpdates.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 fireEvent.click(await screen.findByRole("button",{name:"updates.checkAgain"}));
 await waitFor(()=>expect(finish).toBeDefined());
 m.patch.mockResolvedValueOnce({conversationId:"updates",available:true,paused:true,health:m.health});
 fireEvent.click(screen.getByRole("switch"));await waitFor(()=>expect(screen.getByRole("switch")).toHaveAttribute("aria-checked","false"));
 await act(async()=>finish({conversationId:"updates",available:true,paused:false,health:m.health}));
 expect(screen.getByRole("switch")).toHaveAttribute("aria-checked","false");
 expect(m.patch).toHaveBeenCalledExactlyOnceWith({action:"pause"});
});

it("suspends hidden Updates history polling and refreshes on return",async()=>{
 let poll=()=>{};const interval=vi.spyOn(window,"setInterval").mockImplementation(((callback:()=>void,delay:number)=>{if(delay===60_000)poll=callback;return 1;}) as typeof window.setInterval);
 const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(false);
 const view=await open(false);
 try{
  expect(m.history).toHaveBeenCalledTimes(1);const healthCalls=m.getUpdates.mock.calls.length;
  hidden.mockReturnValue(true);await act(async()=>poll());
  expect(m.history).toHaveBeenCalledTimes(1);expect(m.getUpdates).toHaveBeenCalledTimes(healthCalls);
  hidden.mockReturnValue(false);await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
  expect(m.history).toHaveBeenCalledTimes(2);
 }finally{view.unmount();hidden.mockRestore();interval.mockRestore();}
});