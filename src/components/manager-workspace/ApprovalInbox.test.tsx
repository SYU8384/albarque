import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { ApprovalInbox } from "./ApprovalInbox";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import { dispatchEmailSendSettled } from "@/lib/email-send-events";
const fetchMock = vi.fn();
const ownerState = vi.hoisted(() => ({ userId: "owner" }));
vi.mock("next-intl",async(original)=>{const actual=await original<typeof import("next-intl")>();const en=(await import("@/messages/en.json")).default;
 return {useLocale:()=>"en",useTranslations:(namespace:string)=>actual.createTranslator({locale:"en",messages:en,namespace:namespace as never})};});
vi.mock("next/navigation",()=>({usePathname:()=>window.location.pathname,useSearchParams:()=>new URLSearchParams(window.location.search)}));
vi.mock("./ManagerWorkspaceProvider", () => ({
  useManagerWorkspace: () => ({
    userId: ownerState.userId,
    workspace: { proposalBatches: [] },
    updateWorkspaceState: vi.fn(),
  }),
}));
vi.mock("./ProposalReviewSheet", () => ({
  ProposalReviewSheet: ({ packet, busy, suppressing, onPatch, onRefresh, queueActions }: { packet: { title: string }; busy: boolean; suppressing: boolean; onPatch: (action: string) => void; onRefresh?: (id?: string) => Promise<void>; queueActions: React.ReactNode }) => (
    <div role="dialog">{packet.title}<button disabled={busy} onClick={() => void onRefresh?.("merged-calendar").catch(() => {})}>Resolve same event</button><button disabled={busy} onClick={() => onPatch("approve_selected")}>Approve selected</button><button disabled={busy} onClick={() => onPatch("suppress_similar")}>{suppressing ? "Dismissing…" : "Dismiss and prevent repeats"}</button>{queueActions}</div>
  ),
}));
const item = {
  kind: "email_reply",
  id: "draft-1",
  title: "Contract reply",
  reason: "Reply requested",
  status: "draft",
  updated_at: "2026-09-23T00:00:00Z",
  created_at: "2026-09-23T00:00:00Z",
  queue_updated_at: null,
  item_type: "email_reply",
  source_label: "Alice",
  group_key: "thread-1",
  due_at: null,
  priority: "normal",
  view: "attention",
};
const list = {
  items: [item],
  total: 1,
  counts: { suggested: 1, attention: 1, suggestions: 12, later: 0, history: 280 },
  nextCursor: null,
};
const response = (data: unknown) => new Response(JSON.stringify(data));
beforeEach(() => {
  ownerState.userId = "owner";
  window.history.replaceState({}, "", "/inbox");
  clearClientResourceCacheForUser("owner");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
});
describe("approval decision inbox", () => {
  it("defaults to Suggested and scopes every request to Inbox", async () => {
    fetchMock.mockResolvedValue(response(list));render(<ApprovalInbox destination="inbox"/>);
    expect(await screen.findByText("Contract reply")).toBeInTheDocument();
    expect(screen.getByRole("heading",{name:"Suggested · 1"})).toBeInTheDocument();
    expect(screen.queryByText("Approvals")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox",{name:"Suggestion view"}),{target:{value:"later"}});
    await waitFor(()=>expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("destination=inbox"),undefined));
  });
  it("loads the complete reply only when opened and disables stale sends", async () => {
    const body = "Full message. ".repeat(80);
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        response(
          url.includes("/email_reply/")
            ? {
                draft: {
                  ...item,
                  message_id: "m1",
                  subject: item.title,
                  to_email: "alice@example.com",
                  suggested_reply: body,
                  stale_reason: "thread_reply",
                },
              }
            : list,
        ),
      ),
    );
    render(<ApprovalInbox destination="inbox" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Contract reply/ }),
    );
    expect(await screen.findByText(/Full message\./)).toHaveTextContent(
      body.trim(),
    );
    expect(
      screen.getByRole("button", { name: "Approve & send" }),
    ).toBeDisabled();
  });
  it("preserves version checks when postponing a reply", async () => {
    fetchMock.mockImplementation((url:string)=>Promise.resolve(response(url.includes("/email_reply/")?{draft:{...item,message_id:"m1",to_email:"alice@example.com",suggested_reply:"Hello"}}:url.endsWith("/batch")?{outcomes:[{outcome:"changed"}]}:list)));
    render(<ApprovalInbox destination="inbox"/>);fireEvent.click(await screen.findByRole("button",{name:/Contract reply/}));
    fireEvent.click(await screen.findByRole("button",{name:"Later"}));
    await screen.findByText(/1 could not be changed/);
    const request=fetchMock.mock.calls.find(([url])=>url.endsWith("/batch"));expect(JSON.parse(request![1].body).items[0]).toMatchObject({id:item.id,updatedAt:item.updated_at,queueUpdatedAt:null});
  });

  it("returns once an approval is queued, shows Sending…, and an undone approval goes back to pending", async () => {
    const at = new Date(Date.now() + 10_000).toISOString();
    const queued = (id: string) => ({ id, draftId: item.id, subject: item.title, sendAt: at, undoUntil: at, state: "pending", completedAt: null });
    const sendBodies: unknown[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/email/drafts/draft-1/send" && init?.method === "POST") {
        sendBodies.push(JSON.parse(String(init.body)));
        return Promise.resolve(new Response(JSON.stringify({ queuedSend: queued(`s${sendBodies.length}`), ownerId: "owner" }), { status: 202 }));
      }
      return Promise.resolve(response(url.includes("/email_reply/") ? { draft: { ...item, message_id: "m1", to_email: "alice@example.com", suggested_reply: "Hello" } } : list));
    });
    render(<ApprovalInbox destination="inbox" />);
    fireEvent.click(await screen.findByRole("button", { name: /Contract reply/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve & send" }));
    // The queued send closes the review at once instead of waiting for delivery.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve & send" })).not.toBeInTheDocument());
    const row = screen.getByRole("button", { name: /Contract reply/ });
    expect(row).toBeDisabled();
    expect(within(row).getByRole("status")).toHaveTextContent("Sending…");
    expect(screen.queryByText("Reply sent.")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(sendBodies).toEqual([expect.objectContaining({ expectedUpdatedAt: item.updated_at })]);

    // Undo: the queued send never claimed the draft, so the approval is pending again.
    const listsBefore = fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/review?resource=queue")).length;
    act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...queued("s1"), state: "cancelled" } as never }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Contract reply/ })).toBeEnabled());
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/review?resource=queue")).length).toBeGreaterThan(listsBefore);
    expect(screen.queryByText("Sending…")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Approving again queues exactly one new send.
    fireEvent.click(screen.getByRole("button", { name: /Contract reply/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve & send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(2));
    expect(await screen.findByRole("button", { name: /Contract reply/ })).toBeDisabled();
  });

  it("hides a queued approval once its send completes", async () => {
    const at = new Date(Date.now() + 10_000).toISOString();
    const send = { id: "s1", draftId: item.id, subject: item.title, sendAt: at, undoUntil: at, state: "pending", completedAt: null };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => Promise.resolve(
      url === "/api/email/drafts/draft-1/send" && init?.method === "POST"
        ? new Response(JSON.stringify({ queuedSend: send, ownerId: "owner" }), { status: 202 })
        : response(url.includes("/email_reply/") ? { draft: { ...item, message_id: "m1", to_email: "alice@example.com", suggested_reply: "Hello" } } : list),
    ));
    render(<ApprovalInbox destination="inbox" />);
    fireEvent.click(await screen.findByRole("button", { name: /Contract reply/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve & send" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Contract reply/ })).toBeDisabled());
    act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...send, state: "completed" } as never }));
    // The list may still report the draft until the server catches up; it stays hidden.
    await waitFor(() => expect(screen.queryByRole("button", { name: /Contract reply/ })).not.toBeInTheDocument());
  });

  it("shows load failures rather than a misleading empty success state", async () => {
    fetchMock.mockRejectedValue(new Error("Network unavailable"));
    render(<ApprovalInbox destination="inbox" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Network unavailable",
    );
    expect(screen.queryByText("You’re all caught up")).not.toBeInTheDocument();
  });
});

it("does not load the retired Inbox queue on visits or focus", async()=>{
 render(<ApprovalInbox destination="inbox" reviewOnly />);
 fireEvent(window,new Event("focus"));
 await new Promise(resolve=>setTimeout(resolve,250));
 expect(fetchMock).not.toHaveBeenCalled();
 expect(screen.queryByRole("region",{name:"Suggested"})).not.toBeInTheDocument();
});
it("opens and closes a Updates draft link without loading the retired queue", async()=>{
 window.history.replaceState({},"","/inbox?review=draft-1&reviewKind=email_reply");
 fetchMock.mockResolvedValue(response({item,draft:{...item,message_id:"m1",suggested_reply:"An explicitly requested reply",to_email:"alice@example.com"}}));
 render(<ApprovalInbox destination="inbox" reviewOnly />);
 expect(await screen.findByRole("dialog",{name:"Contract reply"})).toBeInTheDocument();
 expect(screen.getByText("An explicitly requested reply")).toBeInTheDocument();
 expect(fetchMock.mock.calls.every(([url])=>url.includes("/api/approvals/email_reply/draft-1"))).toBe(true);
 fireEvent.click(screen.getByRole("button",{name:"Close details"}));
 expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("opens a work Proposal through the legacy review host", async()=>{
 window.history.replaceState({},"","/proposals?review=proposal-1&reviewKind=proposal");
 fetchMock.mockResolvedValue(response({item: proposalItem, proposal}));
 render(<ApprovalInbox destination="work" reviewOnly />);
 expect(await screen.findByRole("dialog")).toHaveTextContent("CI failure");
 expect(fetchMock.mock.calls.every(([url])=>url.includes("/api/approvals/proposal/proposal-1"))).toBe(true);
});
it("does not reopen a linked Proposal from the previous account", async()=>{
 window.history.replaceState({},"","/proposals?review=proposal-1&reviewKind=proposal");
 const first=deferred<Response>(), second=deferred<Response>();
 fetchMock.mockImplementationOnce(()=>first.promise).mockImplementationOnce(()=>second.promise);
 const view=render(<ApprovalInbox destination="work" reviewOnly />);
 ownerState.userId="other";
 await act(async()=>{view.rerender(<ApprovalInbox destination="work" reviewOnly />);await Promise.resolve();});
 await act(async()=>{first.resolve(response({item:proposalItem,proposal}));await Promise.resolve();});
 expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
 await act(async()=>{second.resolve(response({item:proposalItem,proposal}));await Promise.resolve();});
 expect(await screen.findByRole("dialog")).toHaveTextContent("CI failure");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const proposalItem = {...item, kind: "proposal", id: "proposal-1", item_type: "create_task", status: "pending", view: "suggested"};
const proposal = {id: proposalItem.id, title: "CI failure", status: "pending", updatedAt: item.updated_at,
  mutations: [{id: "m1", kind: "create_task", task: {title: "CI failure"}}], selectedMutationIds: ["m1"], dependencies: [], knowledgeSuggestions: [], canApproveSelected: true};
async function openProposal(preflight: ReturnType<typeof deferred<Response>>, save: ReturnType<typeof deferred<Response>>, refresh: ReturnType<typeof deferred<Response>>) {
  let details = 0;
  let lists = 0;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return save.promise;
    if (url.includes("/api/approvals/proposal/")) return ++details === 1 ? Promise.resolve(response({item: proposalItem, proposal})) : preflight.promise;
    if (url.includes("/api/workspace")) return refresh.promise;
    return ++lists === 1 ? Promise.resolve(response({...list, items: [proposalItem]})) : refresh.promise;
  });
  render(<ApprovalInbox destination="work" followLinks={false} />);
  fireEvent.click(await screen.findByRole("button", {name: /Contract reply/}));
  await screen.findByRole("button", {name: "Dismiss and prevent repeats"});
}
it("acknowledges immediately, blocks repeat clicks, and closes after saving without waiting for refresh", async () => {
  const preflight = deferred<Response>(), save = deferred<Response>(), refresh = deferred<Response>();
  await openProposal(preflight, save, refresh);
  fireEvent.click(screen.getByRole("button", {name: "Dismiss and prevent repeats"}));
  const pending = await screen.findByRole("button", {name: "Dismissing…"});
  expect(pending).toBeDisabled();
  fireEvent.click(pending);
  expect(fetchMock.mock.calls.filter(([url]) => url.includes("/api/approvals/proposal/"))).toHaveLength(2);
  preflight.resolve(response({proposal}));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1));
  const request = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(request![1].body)).toMatchObject({action: "suppress_similar", expectedUpdatedAt: proposal.updatedAt, destination: "work"});
  save.resolve(response({proposal: {...proposal, status: "rejected"}}));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText("Dismissed. Repeats from the same unchanged source will be prevented.")).toBeInTheDocument();
  expect(screen.queryByRole("button", {name: /Contract reply/})).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/review?resource=queue&"))).toHaveLength(2);
});
it("keeps a failed save open and allows retry", async () => {
  const preflight = deferred<Response>(), save = deferred<Response>(), refresh = deferred<Response>();
  await openProposal(preflight, save, refresh);
  fireEvent.click(screen.getByRole("button", {name: "Dismiss and prevent repeats"}));
  preflight.resolve(response({proposal}));
  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
  save.reject(new Error("Save unavailable"));
  expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("Save unavailable");
  expect(screen.getByRole("button", {name: "Dismiss and prevent repeats"})).toBeEnabled();
});
it("handles preliminary fetch failure and clears the pending state", async () => {
  const preflight = deferred<Response>(), save = deferred<Response>(), refresh = deferred<Response>();
  await openProposal(preflight, save, refresh);
  fireEvent.click(screen.getByRole("button", {name: "Dismiss and prevent repeats"}));
  preflight.reject(new Error("Review unavailable"));
  expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("Review unavailable");
  expect(screen.getByRole("button", {name: "Dismiss and prevent repeats"})).toBeEnabled();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});
it("retains the cross-destination review guard", async () => {
  const preflight = deferred<Response>(), save = deferred<Response>(), refresh = deferred<Response>();
  await openProposal(preflight, save, refresh);
  fireEvent.click(screen.getByRole("button", {name: "Dismiss and prevent repeats"}));
  preflight.resolve(response({proposal: {...proposal, mutations: [...proposal.mutations, {id: "m2", kind: "create_contact"}]}}));
  expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("Review the related suggestions separately");
  expect(screen.getByRole("button", {name: "Dismiss and prevent repeats"})).toBeEnabled();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});
it("does not report a successful dismissal as failed when the background refresh fails", async () => {
  const preflight = deferred<Response>(), save = deferred<Response>(), refresh = deferred<Response>();
  await openProposal(preflight, save, refresh);
  fireEvent.click(screen.getByRole("button", {name: "Dismiss and prevent repeats"}));
  preflight.resolve(response({proposal}));
  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
  save.resolve(response({proposal: {...proposal, status: "rejected"}}));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  refresh.reject(new Error("Queue refresh unavailable"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Queue refresh unavailable");
  expect(screen.getByText("Dismissed. Repeats from the same unchanged source will be prevented.")).toBeInTheDocument();
  expect(screen.queryByRole("button", {name: /Contract reply/})).not.toBeInTheDocument();
});
it("does not let a focus refresh cancel the initial proposal detail load", async () => {
  const detail = deferred<Response>();
  fetchMock.mockImplementation((url: string) => url.includes("/api/approvals/proposal/")
    ? detail.promise : Promise.resolve(response({...list,items:[proposalItem]})));
  render(<ApprovalInbox destination="work" followLinks={false}/>);
  fireEvent.click(await screen.findByRole("button",{name:/Contract reply/}));
  await waitFor(()=>expect(fetchMock.mock.calls.filter(([url])=>url.includes("/api/approvals/proposal/"))).toHaveLength(1));
  fireEvent(window,new Event("focus"));
  detail.resolve(response({item:proposalItem,proposal}));
  expect(await screen.findByRole("button",{name:"Dismiss and prevent repeats"})).toBeEnabled();
});

it("opens only the explicitly selected proposal in an embedded window without fetching a queue", async () => {
  fetchMock.mockResolvedValue(response({item: proposalItem, proposal}));
  const dismiss = vi.fn();
  render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" onDismiss={dismiss} />);
  expect(await screen.findByText("CI failure")).toBeInTheDocument();
  expect(screen.queryByText(/Suggested ·/)).not.toBeInTheDocument();
  expect(screen.queryByText("Back to suggestions")).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([url]) => url === "/api/approvals/proposal/proposal-1")).toBe(true);
});
it("shows selected proposal failures without fetching the retired queue", async () => {
  fetchMock.mockRejectedValue(new Error("Proposal unavailable"));
  render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Proposal unavailable");
  expect(fetchMock.mock.calls.every(([url]) => url === "/api/approvals/proposal/proposal-1")).toBe(true);
});it("approves the full selected packet from Today and closes its owner window", async () => {
  const combined = {...proposal, mutations: [...proposal.mutations, {id:"note-1", kind:"create_note", title:"Research note", note:{title:"Research note", bodyMd:"Details"}}], selectedMutationIds:["m1","note-1"]};
  fetchMock.mockImplementation((url:string, init?:RequestInit) => Promise.resolve(response(
    init?.method === "PATCH" ? {proposal:{...combined,status:"approved"}} :
    url === "/api/workspace" ? {} : {item:proposalItem,proposal:combined}
  )));
  const dismiss = vi.fn();
  render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" onDismiss={dismiss} />);
  fireEvent.click(await screen.findByRole("button", {name:"Approve selected"}));
  await waitFor(() => expect(dismiss).toHaveBeenCalledOnce());
  const request = fetchMock.mock.calls.find(([,init]) => init?.method === "PATCH");
  expect(JSON.parse(request![1].body)).toMatchObject({action:"approve_selected",selectedMutationIds:["m1","note-1"],expectedUpdatedAt:proposal.updatedAt});
  expect(JSON.parse(request![1].body)).not.toHaveProperty("destination");
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/review?resource=queue&"))).toBe(false);
});
it("keeps Today's proposal window open through duplicate resolution and approves the returned event revision", async () => {
 const resolved={...proposal,id:"merged-calendar",title:"ICC Japanese Chat Club",updatedAt:"2026-11-09T01:00:00Z",mutations:[{id:"event",kind:"create_calendar_item",calendarItem:{title:"ICC Japanese Chat Club"}}],selectedMutationIds:["event"]};
 fetchMock.mockImplementation((url:string,init?:RequestInit)=>Promise.resolve(response(
  init?.method==="PATCH"?{proposal:{...resolved,status:"approved"}}:
  url==="/api/workspace"?{}:
  url.endsWith("/merged-calendar")?{item:{...proposalItem,id:resolved.id},proposal:resolved}:{item:proposalItem,proposal}
 )));
 const dismiss=vi.fn();
 render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" onDismiss={dismiss}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Resolve same event"}));
 expect(await screen.findByText(resolved.title)).toBeInTheDocument();
 expect(dismiss).not.toHaveBeenCalled();
 expect(fetchMock.mock.calls.some(([,init])=>init?.method==="PATCH")).toBe(false);
 fireEvent.click(screen.getByRole("button",{name:"Approve selected"}));
 await waitFor(()=>expect(dismiss).toHaveBeenCalledOnce());
 const request=fetchMock.mock.calls.find(([,init])=>init?.method==="PATCH");
 expect(request?.[0]).toContain("/merged-calendar");
 expect(JSON.parse(request![1].body)).toMatchObject({expectedUpdatedAt:resolved.updatedAt,selectedMutationIds:["event"]});
});
it("retains the proposal and reports an error if resolution refresh fails", async () => {
 fetchMock.mockImplementation((url:string)=>url.endsWith("/merged-calendar")?Promise.reject(new Error("Refresh unavailable")):Promise.resolve(response({item:proposalItem,proposal})));
 const dismiss=vi.fn();
 render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" onDismiss={dismiss}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Resolve same event"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("Refresh unavailable");
 expect(screen.getByRole("dialog")).toBeInTheDocument();
 expect(dismiss).not.toHaveBeenCalled();
});

it("does not let a focus refresh interrupt the resolved proposal load", async () => {
 const refresh=deferred<Response>();
 fetchMock.mockImplementation((url:string)=>url.endsWith("/merged-calendar")?refresh.promise:Promise.resolve(response({item:proposalItem,proposal})));
 const dismiss=vi.fn();
 render(<ApprovalInbox destination="work" reviewOnly followLinks={false} panelOpen proposalId="proposal-1" onDismiss={dismiss}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Resolve same event"}));
 await waitFor(()=>expect(fetchMock.mock.calls.some(([url])=>url.endsWith("/merged-calendar"))).toBe(true));
 fireEvent(window,new Event("focus"));
 refresh.resolve(response({item:{...proposalItem,id:"merged-calendar"},proposal:{...proposal,id:"merged-calendar",title:"Resolved event"}}));
 expect(await screen.findByText("Resolved event")).toBeInTheDocument();
 expect(screen.getByRole("button",{name:"Approve selected"})).toBeEnabled();
 expect(dismiss).not.toHaveBeenCalled();
 expect(fetchMock.mock.calls.filter(([url])=>url.includes("/api/approvals/proposal/"))).toHaveLength(2);
});
