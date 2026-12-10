import { RoutineBriefingThread } from "./RoutineBriefingThread";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installNativeDialog } from "../../../tests/utils/native-dialog";
let restoreDialog: () => void;
beforeEach(() => { restoreDialog = installNativeDialog(); });
afterEach(() => { cleanup(); restoreDialog(); });
import { useState, type FormEvent, type ReactNode } from "react";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "./ManagerWorkspaceProvider";
import { defaultEmailBriefingSettings } from "@/lib/manager-routines";
import { initialWorkspace } from "@/lib/sample-workspace";
import { navigateClient } from "@/lib/client-navigation";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

vi.mock("@/components/manager-desk/chat-surface", () => ({
  ChatSurface: ({ conversationTitle, headerTitle, threadLeading, messageAccessory, headerLeading, headerActions, messagePrefix, composerAccessory, input, messages, onAsk, onInput, status }: {
    conversationTitle?: string;
    headerTitle?: ReactNode;
    threadLeading?: ReactNode;
    messageAccessory?: (message: any) => ReactNode;
    headerLeading?: ReactNode;
    headerActions?: ReactNode;
    messagePrefix?: (message: any) => ReactNode;
    composerAccessory?: ReactNode;
    input: string;
    messages: Array<{ id: string; body: string }>;
    onAsk: (event: FormEvent<HTMLFormElement>) => Promise<void>;
    onInput: (value: string) => void;
    status: string;
  }) => (
    <section>
      {headerTitle}{headerLeading}{headerActions}{threadLeading}
      <h1 data-testid="conversation-title">{conversationTitle ?? "New chat"}</h1>
      <div>{messages.map((message) => <div key={message.id}>{messagePrefix?.(message)}<p>{message.body}</p>{messageAccessory?.(message)}</div>)}</div>
      {composerAccessory}
      <form onSubmit={(event) => void onAsk(event)}>
        <input aria-label="Message" onChange={(event) => onInput(event.target.value)} value={input} />
        <button type="submit">Send</button>
      </form>
      <p>{status}</p>
    </section>
  )
}));

import { ManagerConversationSurface } from "./ManagerConversationSurface";

const previousConversation = {
  id: "previous-conversation",
  title: "Previous conversation",
  titleSource: "automatic" as const,
  createdAt: "2026-08-23T00:00:00.000Z",
  updatedAt: new Date().toISOString()
};

const namedConversation = {
  id: "new-conversation",
  title: "Plan sponsor outreach",
  titleSource: "automatic" as const,
  createdAt: "2026-08-23T00:01:00.000Z",
  updatedAt: new Date().toISOString()
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function managerValue(): ManagerWorkspaceValue {
  return {
    userId: "owner",
    workspace: {
      ...initialWorkspace,
      chatMessages: [],
      sessions: [],
      canonicalMemoryEntries: []
    },
    assistantName: "Mina",
    checklistCollapsed: true,
    effectiveOnboardingTodos: [],
    showSetupGuideGlow: false,
    handleChecklistCollapse: vi.fn(),
    handleChecklistItemClick: vi.fn(),
    handleChecklistReopen: vi.fn(),
    handleInlineMessageAction: vi.fn(),
    handleInlineMemoryAction: vi.fn(),
    handleInlineProposalAction: vi.fn(),
    rotateChatSession: vi.fn()
  } as unknown as ManagerWorkspaceValue;
}

function WorkHelpHarness({ request }: { request: { id: string; prompt: string } }) {
  const [workHelpRequest, setWorkHelpRequest] = useState<{ id: string; prompt: string }>();
  const manager = {
    ...managerValue(),
    workHelpRequest,
    setWorkHelpRequest
  } as ManagerWorkspaceValue;

  return (
    <ManagerWorkspaceContext.Provider value={manager}>
      <button onClick={() => setWorkHelpRequest(request)} type="button">Open Work Help</button>
      <output data-testid="work-help-state">{workHelpRequest ? "pending" : "cleared"}</output>
      <ManagerConversationSurface />
    </ManagerWorkspaceContext.Provider>
  );
}

describe("ManagerConversationSurface", () => {
  it("opens a ranked recurring finding and its own conversation on the Tasks page", async () => {
    const { recurringGuideResponse } = await import("@/lib/guidance/recurring-guide-response");
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/recurring-tasks/conversation")) return response({ conversationId: "run-chat", seedId: "seed",
        messages: [{ id: "reply", role: "assistant", body: "Review the application deadline first." }] });
      if (String(input).endsWith("/recurring-tasks")) return response(recurringGuideResponse);
      return response({ tasks: [], conversations: [], routines: [], runs: [] });
    }));
    window.history.replaceState(null, "", "/manager?tab=tasks&kind=recurring");
    try {
      renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>, {locale:"en"});
      await screen.findByRole("link", {name:"Comparative Urbanism Fellowship"});
      expect(screen.getByRole("link", {name:"Recurring"})).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("link", {name:"Academic CV.docx"})).toHaveAttribute("href", "/knowledge?view=files&file=11111111-1111-4111-8111-111111111111");
      const composer = await screen.findByRole("textbox", {name:/Reply to Mina about this run/});
      expect(await screen.findByText("Review the application deadline first.")).toBeVisible();
      fireEvent.change(composer, { target: { value: "What are the eligibility criteria?" } });
      expect(screen.getByRole("button", {name: "Send reply"})).toBeEnabled();
      expect(window.location.search).toBe("?tab=tasks&kind=recurring");
      fireEvent.click(screen.getByRole("link", {name:"Tasks"}));
      expect(screen.getByRole("link", {name:"One-time"})).toHaveAttribute("aria-current", "page");
      expect(screen.queryByRole("textbox", {name:"Message"})).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/manager");
    }
  });
  it("folds overflow, loads manual archives only on demand and restores an inactive chat", async () => {
    const old = { ...previousConversation, id: "old", title: "Old planning", updatedAt: new Date(Date.now()-31*86400000).toISOString() };
    const manual = { ...old, id: "manual", title: "Manual archive", archivedAt: old.updatedAt };
    const recent = Array.from({length:12},(_,i)=>({...previousConversation,id:`recent-${i}`,title:`Recent ${i}`,updatedAt:new Date(Date.now()-i*60000).toISOString()}));
    let restored = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if(url === "/api/manager/conversations") return response({conversations:[...recent,restored?{...old,updatedAt:new Date().toISOString()}:old]});
      if(url === "/api/manager/conversations?archived=1") return response({conversations:[manual]});
      if(url === "/api/manager/routines?includeDeleted=1") return response({routines:[]});
      if(url === "/api/manager/chat-runs") return response({runs:[]});
      if(url === "/api/manager/tasks") return response({tasks:[],canStart:false});
      if(url === "/api/manager/conversations/old") {
        if(init?.method === "PATCH") restored = true;
        return response({conversation:{...old,updatedAt:new Date().toISOString()},messages:[{id:"history",role:"assistant",body:"Preserved planning history"}]});
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
    await screen.findByText("More chats (2)");
    expect(screen.getByRole("button",{name:"Recent 11"})).not.toBeVisible();
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/conversations?archived=1",expect.anything());
    fireEvent.click(screen.getByText("More chats (2)"));
    expect(screen.getByRole("button",{name:"Recent 11"})).toBeVisible();
    fireEvent.click(screen.getByText("Archived chats"));
    await screen.findByRole("button",{name:"Restore and open Manual archive"});
    fireEvent.click(screen.getByRole("button",{name:"Restore and open Old planning"}));
    await screen.findByText("Preserved planning history");
    expect(restored).toBe(true);
    expect(screen.getByRole("button",{name:"Old planning"})).toBeVisible();
    expect(screen.queryByRole("button",{name:"Restore and open Old planning"})).not.toBeInTheDocument();
  });
  it("refreshes the generated title when a background run finishes after admission", async () => {
    let done = false;
    const pending = { ...namedConversation, title: "New chat", titleSource: "pending" };
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/manager/conversations") return response({ conversations: [done ? namedConversation : pending] });
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/chat-runs") return response({ runs: [{ id: "background", conversationId: namedConversation.id, status: done ? "succeeded" : "running", updatedAt: done ? "2026-10-24T01:01:00Z" : "2026-10-24T01:00:00Z" }] });
      if (url === `/api/manager/conversations/${namedConversation.id}`) return response({ conversation: done ? namedConversation : pending, messages: [{ id: "answer", role: "assistant", body: done ? "Finished outreach plan" : "Saved question" }] });
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^New chat/ })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole("button", { name: /^New chat/ })[1]);
    await screen.findByText("Saved question");
    expect(screen.getByTestId("conversation-title")).toHaveTextContent("New chat");
    done = true;
    fireEvent.focus(window);
    await screen.findByText("Finished outreach plan");
    await waitFor(() => expect(screen.getByTestId("conversation-title")).toHaveTextContent("Plan sponsor outreach"));
    expect(screen.getByRole("button", { name: "Plan sponsor outreach" })).toBeInTheDocument();
  });

  it("opens Updates without flashing workspace or latest routine history while requests are pending", async () => {
    let resolveHistory!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveHistory = resolve; });
    const manager = managerValue(); manager.workspace.chatMessages = [{ id:"legacy", role:"user", body:"Legacy workspace history" }];
    vi.stubGlobal("fetch",vi.fn(async(input)=>{
      const url=String(input);
      if(url==="/api/manager/updates/history")return pending;
      if(url.startsWith("/api/manager/updates?"))return response({conversationId:"updates",available:true,paused:false,unread:0,dismissedEventIds:[]});
      if(url.startsWith("/api/manager/updates/action-state?"))return response({actions:[],hiddenMessageIds:[]});
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={manager}><ManagerConversationSurface updatesOnly/></ManagerWorkspaceContext.Provider>);
    await screen.findByRole("heading",{name:"Activity history"});
    expect(screen.queryByText("Legacy workspace history")).toBeNull();
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/manager/updates/history",expect.anything()));
    expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).includes("/routines"))).toBe(false);
    await act(async()=>resolveHistory(response({conversationId:"updates",messages:[{id:"highlight",role:"assistant",body:"Updates content",proactive:{eventId:"event",highlight:{summary:"Updates content",significance:"",nextStep:"",evidence:[]}}}],nextCursor:null,readAt:"2026-01-01"})));
    await screen.findByRole("button",{name:/Updates content/});expect(screen.queryByText("Unrelated routine history")).toBeNull();
  });
  it.each([false, true])("preserves the selected chat on Manager navigation (from another tab: %s) and preserves the chat draft", async fromAnotherTab => {
    const baseFetch = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/manager/updates?")) return response({ conversationId: "updates", paused: false, available: true, unread: 0, dismissedEventIds: [] });
      if (url === "/api/manager/conversations/updates") return response({ messages: [{ id: "highlight", role: "user", body: "Your highlights" }] });
      return baseFetch(input, init);
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await screen.findByText("Old conversation message");
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Unfinished chat draft" } });
    if (fromAnotherTab) act(() => navigateClient("/inbox"));
    act(() => navigateClient("/manager"));
    expect(screen.getByText("Old conversation message")).toBeVisible();
    expect(screen.getByTestId("conversation-title")).toHaveTextContent("Previous conversation");
    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await screen.findByText("Old conversation message");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Unfinished chat draft");
  });

  it("ignores a pending routine response after starting a new chat", async () => {
    let resolveRoutines!: (value: Response) => void;
    const pending=new Promise<Response>(resolve=>{resolveRoutines=resolve;});
    const original=fetch;
    vi.stubGlobal("fetch",vi.fn((input,init)=>String(input)==="/api/manager/routines?includeDeleted=1"?pending:original(input,init)));
    window.history.replaceState(null,"","/manager?routine=routine-1");
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface/></ManagerWorkspaceContext.Provider>);
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/manager/routines?includeDeleted=1",expect.anything()));
    fireEvent.click(screen.getByRole("button",{name:"New chat"}));
    await act(async()=>resolveRoutines(response({routines:[{id:"routine-1",conversationId:"briefing-conversation",status:"active"}]})));
    expect(screen.getByTestId("conversation-title")).toHaveTextContent("New chat");
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/conversations/briefing-conversation",expect.anything());
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/routines/routine-1",expect.anything());
  });
  it("keeps retired briefing creation unavailable instead of bypassing interpretation and confirmation", async () => {
    vi.stubGlobal("fetch",vi.fn(async input=>{
      const url=String(input);
      if(url==="/api/manager/updates/history")return response({conversationId:"updates",messages:[],nextCursor:null,readAt:"2026-01-01"});
      if(url.startsWith("/api/manager/updates?"))return response({conversationId:"updates",available:true,paused:false,unread:0,dismissedEventIds:[]});
      return response({actions:[],hiddenMessageIds:[]});
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface updatesOnly/></ManagerWorkspaceContext.Provider>);
    await screen.findByRole("heading",{name:"Activity history"});
    expect(screen.queryByRole("tab",{name:"Briefing"})).toBeNull();
    expect(screen.queryByRole("button",{name:"New briefing"})).toBeNull();
    expect(screen.queryByRole("button",{name:"Interpret instructions"})).toBeNull();
    expect(vi.mocked(fetch).mock.calls.every(([,init])=>!init?.method || init.method==="GET")).toBe(true);
  });
  beforeEach(() => {
    window.history.replaceState(null, "", "/manager");
    let agentFinished = false;
    let clientTurnId = "";
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/manager/conversations" && (!init?.method || init.method === "GET")) {
        return response({ conversations: agentFinished ? [namedConversation, previousConversation] : [previousConversation] });
      }
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/conversations/previous-conversation") {
        return response({ messages: [{ id: "old-message", role: "assistant", body: "Old conversation message" }] });
      }
      if (url === "/api/manager/conversations" && init?.method === "POST") {
        return response({ conversation: { ...namedConversation, title: "New chat", titleSource: "pending" } }, 201);
      }
      if (url === "/api/manager/chat-runs" && init?.method !== "POST") return response({runs:[]});
      if (url === "/api/manager/chat-runs") {
        agentFinished = true;
        clientTurnId = JSON.parse(String(init?.body)).clientTurnId;
        return response({ run:{clientTurnId,id:"run",conversationId:"new-conversation",status:"succeeded",updatedAt:"2026-10-21T00:00:00Z"} });
      }
      if (url === "/api/manager/conversations/new-conversation") {
        return response({ messages: [{ id: "new-message", chatRunId: "run", role: "user", body: "Help me plan sponsor outreach" }] });
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }));
  });

  it("prefills a relationship question without sending it", async () => {
    window.history.replaceState(null, "", "/manager?relationship=person-1");
    const manager = managerValue();
    manager.workspace.contacts = [{ id: "person-1", label: "Clara Prescott", kind: "other", entityType: "person", status: "active", notes: "", updatedAt: "2026-11-08" }];
    renderWithIntl(<ManagerWorkspaceContext.Provider value={manager}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
    expect(await screen.findByLabelText("Message")).toHaveValue("What do I need to remember about Clara Prescott? Summarize our recent context and suggest whether a follow-up would be useful.");
    expect(window.location.search).toBe("");
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/chat-runs", expect.objectContaining({ method: "POST" }));
  });

  it("preserves an existing new-chat draft when opening relationship context", async () => {
    sessionStorage.setItem("om-manager-draft:new-chat:", "Keep my existing draft");
    window.history.replaceState(null, "", "/manager?relationship=person-1");
    const manager = managerValue();
    manager.workspace.contacts = [{ id: "person-1", label: "Clara Prescott", kind: "other", entityType: "person", status: "active", notes: "", updatedAt: "2026-11-08" }];
    renderWithIntl(<ManagerWorkspaceContext.Provider value={manager}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
    expect(await screen.findByLabelText("Message")).toHaveValue("Keep my existing draft");
    sessionStorage.removeItem("om-manager-draft:new-chat:");
  });

  it.each(["active", "paused"])("retains a %s legacy briefing's saved history without restoring retired scheduling controls", async status => {
    const messages=[{id:"briefing-message",role:"assistant" as const,body:"Saved briefing history"}];
    const routine={id:"routine-1",title:"Email briefing",kind:"email_briefing",status,conversationId:"briefing-conversation"};
    vi.stubGlobal("fetch",vi.fn(async(input)=>{
      const url=String(input);
      if(url==="/api/manager/conversations")return response({conversations:[previousConversation,{...previousConversation,id:"briefing-conversation",title:"Email briefing"}]});
      if(url==="/api/manager/routines?includeDeleted=1")return response({routines:[routine]});
      if(url==="/api/manager/chat-runs")return response({runs:[]});
      if(url==="/api/manager/tasks")return response({tasks:[],canStart:false});
      return response({messages:[]});
    }));
    const view=renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface/><RoutineBriefingThread messages={messages} timeZone="UTC" renderMessage={item=><p>{item.body}</p>}/></ManagerWorkspaceContext.Provider>);
    await screen.findByRole("button",{name:"Previous conversation"});
    expect(screen.getByText("Saved briefing history")).toBeVisible();
    expect(screen.queryByRole("button",{name:"Email briefing"})).toBeNull();
    expect(screen.queryByRole("button",{name:"New briefing"})).toBeNull();
    expect(messages[0].body).toBe("Saved briefing history");
    expect(vi.mocked(fetch).mock.calls.every(([,init])=>!init?.method || init.method==="GET")).toBe(true);view.unmount();
  });
  it("preserves a newer Updates item draft when a report conversation request fails after switching surfaces", async () => {
    let finish!: (value: Response)=>void;const pending=new Promise<Response>(resolve=>{finish=resolve;});const original=fetch;
    vi.stubGlobal("fetch",vi.fn((input,init)=>{
      const url=String(input);
      if(url==="/api/manager/chat-runs"&&init?.method==="POST")return pending;
      if(url==="/api/manager/updates/history")return Promise.resolve(response({conversationId:"updates",messages:[updateFixture("highlight","Your highlights")],nextCursor:null,readAt:"2026-01-01"}));
      if(url.startsWith("/api/manager/updates/history?message="))return Promise.resolve(response({messages:[updateFixture("highlight","Your highlights")]}));
      if(url.startsWith("/api/manager/updates?"))return Promise.resolve(response({conversationId:"updates",available:true,paused:false,unread:0,dismissedEventIds:[]}));
      if(url.startsWith("/api/manager/updates"))return Promise.resolve(response({actions:[],hiddenMessageIds:[]}));
      return original(input,init);
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><SurfaceSwitcher/></ManagerWorkspaceContext.Provider>);
    fireEvent.click(await screen.findByRole("button",{name:"Previous conversation"}));await screen.findByText("Old conversation message");
    fireEvent.change(screen.getByRole("textbox",{name:"Message"}),{target:{value:"Report question"}});fireEvent.click(screen.getByRole("button",{name:"Send"}));
    await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url)==="/api/manager/chat-runs"&&init?.method==="POST")).toBe(true));
    fireEvent.click(screen.getByRole("button",{name:"Open Updates"}));fireEvent.click(await screen.findByRole("button",{name:/Your highlights/}));
    const composer=await screen.findByRole("textbox",{name:"Message Mina"});fireEvent.change(composer,{target:{value:"Newer Updates question"}});
    await act(async()=>finish(response({error:"Report request failed"},503)));
    expect(composer).toHaveValue("Newer Updates question");expect(sessionStorage.getItem("albarque.update-draft.owner.updates.highlight")).toBe("Newer Updates question");
  });
  it("consumes explicit Work help once in a new conversation", async () => {
    const manager = managerValue();
    manager.workHelpRequest = {id:"help-1",prompt:"Decide whether ERIA is worth attending. Source mail-1."};
    manager.setWorkHelpRequest = vi.fn();
    const view = renderWithIntl(<ManagerWorkspaceContext.Provider value={manager}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>, {locale:"en"});
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/manager/chat-runs", expect.objectContaining({method:"POST"})));
    const calls = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/chat-runs" && init?.method === "POST");
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({conversationId:"new-conversation",userMessage:manager.workHelpRequest.prompt});
    expect(manager.setWorkHelpRequest).toHaveBeenCalledWith(undefined);
    expect(screen.queryByText("Old conversation message")).not.toBeInTheDocument();
    view.unmount();
  });

  it("keeps a sanitized Work Help failure visible after a stale routine selection", async () => {
    let resolveRoutine: ((value: Response) => void) | undefined;
    const pendingRoutine = new Promise<Response>((resolve) => { resolveRoutine = resolve; });
    let agentCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/manager/conversations" && (!init?.method || init.method === "GET")) {
        return response({ conversations: [previousConversation] });
      }
      if (url === "/api/manager/routines?includeDeleted=1") {
        return pendingRoutine;
      }
      if (url === "/api/manager/conversations/previous-conversation") {
        return response({ messages: [{ id: "old-message", role: "assistant", body: "Old conversation message" }] });
      }
      if (url === "/api/manager/routines/routine-1") return pendingRoutine;
      if (url === "/api/manager/conversations" && init?.method === "POST") {
        return response({ conversation: { ...namedConversation, title: "New chat", titleSource: "pending" } }, 201);
      }
      if (url === "/api/manager/chat-runs" && init?.method !== "POST") return response({runs:[]});
      if (url === "/api/manager/chat-runs") {
        agentCalls += 1;
        return agentCalls === 1
          ? response({ error: "No model could complete this request. Check connection health and workflow routes in LLMs.", reply: "No model could complete this request. Check connection health and workflow routes in LLMs.", code: "no_compatible_model", retryable: true }, 503)
          : response({ run:{id:"run",conversationId:"new-conversation",status:"succeeded",updatedAt:"2026-10-21T00:00:00Z"} });
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }));

    window.history.replaceState(null, "", "/manager?routine=routine-1");
    const helpRequest = { id: "help-after-hidden-routine", prompt: "Help me decide whether this outreach is worth pursuing. Source mail-1." };
    const view = renderWithIntl(<WorkHelpHarness request={helpRequest} />, { locale: "en" });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/manager/routines?includeDeleted=1", { cache: "no-store" }));

    act(() => navigateClient("/work"));
    fireEvent.click(screen.getByRole("button", { name: "Open Work Help" }));
    act(() => navigateClient("/manager"));

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/chat-runs" && init?.method === "POST")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("work-help-state")).toHaveTextContent("cleared"));
    await act(async () => {
      resolveRoutine?.(response({ routines: [{ id: "routine-1", title: "Old email briefing", kind: "email_briefing", status: "active", conversationId: "briefing-conversation" }] }));
    });

    await waitFor(() => expect(screen.getByText("No model could complete this request. Check connection health and workflow routes in LLMs.")).toBeInTheDocument());
    expect(screen.queryByText(/LLM_BLOCKED/)).not.toBeInTheDocument();
    expect(screen.getByTestId("conversation-title")).toHaveTextContent("New chat");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(helpRequest.prompt);
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/conversations/briefing-conversation", expect.anything());
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/conversations" && init?.method === "POST")).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("/api/work/"))).toHaveLength(0);
    const agentRequests = vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/chat-runs" && init?.method === "POST");
    expect(JSON.parse(String(agentRequests[0][1]?.body))).toMatchObject({ userMessage: helpRequest.prompt, conversationId: "new-conversation" });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/chat-runs" && init?.method === "POST")).toHaveLength(2));
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/conversations" && init?.method === "POST")).toHaveLength(1);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls.filter(([url, init]) => url === "/api/manager/chat-runs" && init?.method === "POST")[1][1]?.body))).toMatchObject({ userMessage: helpRequest.prompt, conversationId: "new-conversation" });
    view.unmount();
  });

  it("does not let a stale conversation fetch overwrite a new chat", async () => {
    let resolvePrevious: ((value: Response) => void) | undefined;
    const pendingPrevious = new Promise<Response>((resolve) => { resolvePrevious = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/manager/conversations" && (!init?.method || init.method === "GET")) return response({ conversations: [previousConversation] });
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/conversations/previous-conversation") return pendingPrevious;
      if (url === "/api/manager/conversations" && init?.method === "POST") return response({ conversation: { ...namedConversation, title: "New chat", titleSource: "pending" } }, 201);
      if (url === "/api/manager/chat-runs") return response({ run: {id:"run",conversationId:"new-conversation",status:"succeeded",updatedAt:"2026-10-21T00:00:00Z"} });
      if (url === "/api/manager/conversations/new-conversation") return response({ messages: [{ id: "new-message", role: "assistant", body: "New conversation message" }] });
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }));

    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>, { locale: "en" });
    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/manager/conversations/previous-conversation", { cache: "no-store" }));

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Start a new chat" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("New conversation message");

    await act(async () => {
      resolvePrevious?.(response({ messages: [{ id: "old-message", role: "assistant", body: "Old conversation message" }] }));
    });
    expect(screen.getByText("New conversation message")).toBeInTheDocument();
    expect(screen.queryByText("Old conversation message")).not.toBeInTheDocument();
  });

  it("keeps an explicit new chat blank until its first message is sent and then shows its generated title", async () => {
    renderWithIntl(
      <ManagerWorkspaceContext.Provider value={managerValue()}>
        <ManagerConversationSurface />
      </ManagerWorkspaceContext.Provider>,
      { locale: "en" }
    );

    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await screen.findByText("Old conversation message");
    expect(screen.getByTestId("conversation-title")).toHaveTextContent("Previous conversation");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    });

    expect(screen.getByTestId("conversation-title")).toHaveTextContent("New chat");
    expect(screen.queryByText("Old conversation message")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous conversation" })).not.toHaveClass("active");
    expect(fetch).not.toHaveBeenCalledWith("/api/manager/conversations", expect.objectContaining({ method: "POST" }));

    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Help me plan sponsor outreach" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.getByTestId("conversation-title")).toHaveTextContent("Plan sponsor outreach"));
    expect(fetch).toHaveBeenCalledWith("/api/manager/conversations", expect.objectContaining({ method: "POST" }));
    expect(screen.getByText("Help me plan sponsor outreach")).toBeInTheDocument();
  });

  it("opens the chats and routines drawer from the header toggle and closes it after a selection", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    renderWithIntl(
      <ManagerWorkspaceContext.Provider value={managerValue()}>
        <ManagerConversationSurface />
      </ManagerWorkspaceContext.Provider>,
      { locale: "en" }
    );

    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await screen.findByText("Old conversation message");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open chats" }));
    const dialog = screen.getByRole("dialog", { name: "Chats" });
    expect(within(dialog).getByRole("button", { name: "Previous conversation" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Previous conversation" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("Updates monitoring and unread visit", () => {
  let monitorView: ReturnType<typeof renderWithIntl>;
  const highlight = updateFixture("new-highlight", "New personal request");
  function setup(options: { available?: boolean; readAt?: string; failToggle?: boolean; pendingToggle?: Promise<Response>; pendingRead?: Promise<Response>; active?: boolean; olderDate?: string } = {}) {
    let state = { conversationId: "updates", paused: false, available: options.available ?? true, readAt: options.readAt ?? "2026-10-19T01:00:00Z", unread: 1, dismissedEventIds: [] };
    const fetch = vi.fn(async (raw: RequestInfo | URL, init?: RequestInit) => {
      const url = String(raw);
      if (url.startsWith("/api/manager/updates/history")) return response({ conversationId:"updates", nextCursor:null, readAt:state.readAt, messages:url.includes("?message=") ? [highlight] : [{...updateFixture("old","Earlier request"),createdAt:options.olderDate ?? "2026-10-19T00:00:00Z"},highlight] });
      if (url.startsWith("/api/manager/updates/action-state")) return response({actions:[],hiddenMessageIds:[]});
      if (url.startsWith("/api/manager/updates")) {
        if (init?.method === "PATCH") {
          const { action } = JSON.parse(String(init.body));
          if (action === "read" && options.pendingRead) return options.pendingRead;
          if (action === "read") state = { ...state, readAt: highlight.createdAt, unread: 0 };
          else {
            if (options.pendingToggle) return options.pendingToggle;
            if (options.failToggle) return response({ error: "Failed" }, 500);
            state = { ...state, paused: action === "pause" };
          }
        }
        return response(state);
      }
      if (url === "/api/manager/conversations") return response({ conversations: [{ ...previousConversation, id: "updates", kind: "proactive", title: "Updates" }, previousConversation] });
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/conversations/updates") return response({ messages: [{ ...highlight, id: "old", body: "Earlier request", createdAt: options.olderDate ?? "2026-10-19T00:00:00Z" }, highlight] });
      if (url === "/api/manager/conversations/previous-conversation") return response({ messages: [] });
      return response({});
    });
    vi.stubGlobal("fetch", fetch);
    monitorView = renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface updatesOnly active={options.active ?? true} /></ManagerWorkspaceContext.Provider>);
    return fetch;
  }
  it("groups Updates by local date and returns to Today", async () => {
    setup({ olderDate: "2026-10-16T02:00:00Z" });
    await screen.findByText("New personal request");
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings).toHaveLength(2);
    expect(headings[0]).toHaveTextContent(/October (18|19), 2026/);
    expect(headings[1]).toHaveTextContent(/October (15|16), 2026/);
    expect(screen.getByRole("link", { name: "Back to Today" })).toHaveAttribute("href", "/today");
  });
  it("does not acknowledge new updates while its preserved surface is hidden", async () => {
    const fetch = setup();
    await screen.findByText("New personal request");
    monitorView.rerender(<ManagerWorkspaceContext.Provider value={managerValue()}><ManagerConversationSurface updatesOnly active={false}/></ManagerWorkspaceContext.Provider>);
    const before = fetch.mock.calls.length;
    await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
    expect(fetch.mock.calls).toHaveLength(before);
    expect(fetch.mock.calls.some(([, init]) => String(init?.body).includes('"read"'))).toBe(false);
  });
  it("saves the switch, keeps manual drafts, and preserves the divider after read acknowledgement", async () => {
    const fetch = setup();
    const toggle = await screen.findByRole("switch", { name: "Automatic activity monitoring" });
    await screen.findByText("New personal request");
    fireEvent.click(screen.getByRole("button",{name:/New personal request/}));
    await screen.findByRole("textbox",{name:"Message Mina"});
    await waitFor(() => expect(fetch.mock.calls.some(([,init]) => String(init?.body).includes('"read"'))).toBe(true));
    expect(screen.getByRole("separator", { name: "New updates" }).nextSibling).toHaveTextContent("New personal request");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Mina" }), { target: { value: "Unsent question" } });
    fireEvent.click(screen.getByRole("button",{name:"Close"}));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(screen.getByRole("button",{name:/New personal request/}));
    expect(await screen.findByRole("textbox", { name: "Message Mina" })).toHaveValue("Unsent question");
    expect(screen.queryByText(/Watching for important/)).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
  });
  it("does not let a delayed read response undo a saved monitoring change", async () => {
    let resolve!: (value: Response) => void;
    setup({ pendingRead: new Promise<Response>(r => { resolve = r; }) });
    const toggle = await screen.findByRole("switch");
    await screen.findByRole("separator");
    fireEvent.click(screen.getByRole("button",{name:/New personal request/}));
    await screen.findByRole("textbox",{name:"Message Mina"});
    fireEvent.click(screen.getByRole("button",{name:"Close"}));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    await act(async () => resolve(response({ paused: false, readAt: highlight.createdAt, unread: 0 })));
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("separator")).toBeVisible();
  });
  it("retains the confirmed setting and shows a localized error when saving fails", async () => {
    setup({ failToggle: true });
    const toggle = await screen.findByRole("switch");
    fireEvent.click(toggle);
    await screen.findByText("Could not save activity monitoring settings. Please try again.");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toBeDisabled();
  });
  it("disables during saving without clearing the confirmed state", async () => {
    let resolve!: (value: Response) => void;
    setup({ pendingToggle: new Promise<Response>(r => { resolve = r; }) });
    const toggle = await screen.findByRole("switch");
    fireEvent.click(toggle);
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await act(async () => resolve(response({ paused: true })));
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });
  it("retains connect guidance and disables monitoring when no connector is available", async () => {
    setup({ available: false });
    expect(await screen.findByRole("switch")).toBeDisabled();
    expect(screen.getByText("Connect email to receive personal highlights.")).toBeVisible();
  });
  it("does not insert a divider for fully read messages", async () => {
    setup({ readAt: "2026-10-19T03:00:00Z" });
    await screen.findByText("New personal request");
    expect(screen.queryByRole("separator")).toBeNull();
  });
});


describe("chat navigation ownership regression", () => {
  it.each([false,true])("keeps Updates selected when a slow investigation completes (failure: %s)", async failure => {
    let finish!: (value: Response) => void;
    const slow = new Promise<Response>(resolve => { finish = resolve; });
    const proactive = { ...previousConversation, id: "updates", kind: "proactive", title: "Updates" };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/manager/chat-runs")) return init?.method === "POST" ? slow : response({ runs: [] });
      if (url === "/api/manager/chat-runs") return slow;
      if (url === "/api/manager/conversations") return response({ conversations: [previousConversation, proactive] });
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/updates/history") return response({conversationId:"updates",messages:[updateFixture("highlight","Your highlights")],nextCursor:null,readAt:"2026-01-01"});
      if (url.startsWith("/api/manager/updates/history?message=")) return response({messages:[updateFixture("highlight","Your highlights")]});
      if (url.startsWith("/api/manager/updates")) return response({ conversationId: "updates", available: true, paused: false, unread: 0, dismissedEventIds: [],actions:[],hiddenMessageIds:[] });
      if (url.endsWith("/updates")) return response({ messages: [{ id: "highlight", role: "assistant", body: "Your highlights" }] });
      if (url.endsWith("/previous-conversation")) return response({ messages: [{ id: "old", role: "assistant", body: "Investigation chat" }] });
      return response({});
    }));
    renderWithIntl(<ManagerWorkspaceContext.Provider value={managerValue()}><SurfaceSwitcher /></ManagerWorkspaceContext.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "Previous conversation" }));
    await screen.findByText("Investigation chat");
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Find the RA email history" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) => init?.method === "POST" && String(url)==="/api/manager/chat-runs")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Open Updates" }));
    await screen.findByText("Your highlights");
    fireEvent.click(screen.getByRole("button",{name:/Your highlights/}));
    fireEvent.change(await screen.findByRole("textbox", { name: "Message Mina" }), { target: { value: "My Updates draft" } });
    await act(async () => { finish(failure?response({error:"Source investigation failed"},503):response({run:{id:"run-1",conversationId:"previous-conversation",status:"running",updatedAt:new Date().toISOString()}},202)); });
    expect(screen.getByRole("heading",{name:"Activity history"})).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message Mina" })).toHaveValue("My Updates draft");
    expect(screen.getByRole("button",{name:/Your highlights/})).toBeVisible();
  });
});

function SurfaceSwitcher() {
 const [updates,setUpdates]=useState(false);
 return <><button onClick={()=>setUpdates(true)}>Open Updates</button><button onClick={()=>setUpdates(false)}>Albarque</button><div hidden={updates}><ManagerConversationSurface /></div><div hidden={!updates}><ManagerConversationSurface updatesOnly active={updates} /></div></>;
}

function updateFixture(id: string, body: string) { return { id, role: "assistant", body, createdAt: "2026-10-19T02:00:00Z", proactive: { eventId:id, highlight:{summary:body,significance:"",nextStep:"",evidence:[]} } }; }
