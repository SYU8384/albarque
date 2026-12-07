import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useInboxRealtime } from "./use-inbox-realtime";
const { create, invalidateMailbox } = vi.hoisted(() => ({ create: vi.fn(), invalidateMailbox: vi.fn() }));
vi.mock("@/lib/supabase-browser", () => ({ createSupabaseBrowserClient: create }));
vi.mock("@/lib/mailbox-cache", () => ({ invalidateMailboxCaches: invalidateMailbox }));
let changes: Record<string, (value?: unknown) => void>, remove: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers(); changes = {}; remove = vi.fn();
  const channel = { on: vi.fn((_event, config, callback) => { changes[config.table] = callback; return channel; }), subscribe: vi.fn(callback => { callback("SUBSCRIBED"); return channel; }) };
  create.mockReturnValue({ channel: vi.fn(() => channel), removeChannel: remove });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks(); });
it("notifies Today of a saved project handoff without refreshing mail", () => {
  const callbacks = {
    scope: "today" as const, ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(),
    projectAttentionChanged: vi.fn(), connectionChanged: vi.fn()
  };
  const { unmount } = renderHook(() => useInboxRealtime("owner", true, callbacks));
  const channel = create.mock.results[0].value.channel.mock.results[0].value;
  for (const event of ["INSERT", "UPDATE"]) {
    expect(channel.on).toHaveBeenCalledWith("postgres_changes", {
      event, schema: "public", table: "today_project_attention_changes", filter: "user_id=eq.owner"
    }, expect.any(Function));
  }
  act(() => changes.today_project_attention_changes());
  expect(callbacks.projectAttentionChanged).toHaveBeenCalledOnce();
  expect(callbacks.refresh).not.toHaveBeenCalled();
  unmount();
  act(() => changes.today_project_attention_changes());
  expect(callbacks.projectAttentionChanged).toHaveBeenCalledOnce();
});

it("refreshes new mail immediately, coalesces bursts and releases its subscription", () => {
  const callbacks = { ignoreMessage: vi.fn(id => id === "local"), invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn() };
  const { unmount } = renderHook(() => useInboxRealtime("owner", true, callbacks));
  expect(callbacks.connectionChanged).toHaveBeenCalledWith(true);
  act(() => { changes.email_labels(); changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "new" } }); });
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  act(() => { changes.email_messages({ table: "email_messages", eventType: "UPDATE", new: { id: "local" } }); vi.advanceTimersByTime(700); });
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  act(() => { changes.email_drafts(); changes.email_labels(); vi.advanceTimersByTime(700); });
  expect(invalidateMailbox).toHaveBeenCalledOnce();
  expect(callbacks.refresh).toHaveBeenCalledTimes(2);
  unmount(); expect(remove).toHaveBeenCalledOnce();
});
it("does not subscribe while the standalone reader is active", () => {
  renderHook(() => useInboxRealtime("owner", false, { ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn() }));
  expect(create).not.toHaveBeenCalled();
});

it("defers hidden-tab realtime work and reconciles once when visible", () => {
  let visibility: DocumentVisibilityState = "hidden";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const callbacks = { ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn() };
  const conversationChanged = vi.fn();
  window.addEventListener("email-conversation-changed", conversationChanged);
  const { unmount } = renderHook(() => useInboxRealtime("owner", true, callbacks));
  act(() => {
    changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "new" } });
    changes.email_drafts(); changes.email_labels(); vi.advanceTimersByTime(30_000);
  });
  expect(callbacks.refresh).not.toHaveBeenCalled();
  expect(callbacks.invalidate).not.toHaveBeenCalled();
  expect(conversationChanged).not.toHaveBeenCalled();
  expect(invalidateMailbox).not.toHaveBeenCalled();
  act(() => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
  expect(callbacks.invalidate).toHaveBeenCalledExactlyOnceWith(true);
  expect(invalidateMailbox).toHaveBeenCalledOnce();
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  expect(conversationChanged).toHaveBeenCalledOnce();
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  unmount(); window.removeEventListener("email-conversation-changed", conversationChanged); vi.restoreAllMocks();
});

it("defers a scheduled refresh if the tab becomes hidden", () => {
  let visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const callbacks = { ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn() };
  const { unmount } = renderHook(() => useInboxRealtime("owner", true, callbacks));
  act(() => { changes.email_labels(); visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); vi.advanceTimersByTime(700); });
  expect(callbacks.refresh).not.toHaveBeenCalled();
  act(() => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  unmount(); vi.restoreAllMocks();
});

it("drops deferred work on owner change and unmount", () => {
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const callbacks = { ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn() };
  const { rerender, unmount } = renderHook(({ owner }) => useInboxRealtime(owner, true, callbacks), { initialProps: { owner: "old" } });
  act(() => changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "old-mail" } }));
  rerender({ owner: "new" }); visible.mockReturnValue("visible");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(callbacks.refresh).not.toHaveBeenCalled();
  unmount();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); vi.advanceTimersByTime(1000); });
  expect(callbacks.refresh).not.toHaveBeenCalled(); vi.restoreAllMocks();
});
it("leaves the return-to-tab fetch to an existing visibility owner", () => {
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const callbacks = { ignoreMessage: () => false, invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn(), refreshOnVisibility: false };
  renderHook(() => useInboxRealtime("owner", true, callbacks));
  act(() => changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "new" } }));
  visible.mockReturnValue("visible");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); vi.advanceTimersByTime(1000); });
  expect(callbacks.invalidate).toHaveBeenCalledExactlyOnceWith(true);
  expect(callbacks.refresh).not.toHaveBeenCalled();
});
it("bounds an INSERT burst to a leading refresh and one trailing reconciliation",()=>{
 const callbacks={ignoreMessage:()=>false,invalidate:vi.fn(),refresh:vi.fn(),connectionChanged:vi.fn()};
 const changed=vi.fn();window.addEventListener("email-conversation-changed",changed);
 const mounted=renderHook(()=>useInboxRealtime("owner",true,callbacks));
 act(()=>{for(let i=0;i<20;i++)changes.email_messages({table:"email_messages",eventType:"INSERT",new:{id:"mail-"+i}});});
 expect(callbacks.refresh).toHaveBeenCalledOnce();expect(callbacks.invalidate).toHaveBeenCalledOnce();expect(changed).toHaveBeenCalledOnce();
 act(()=>vi.advanceTimersByTime(700));
 expect(callbacks.refresh).toHaveBeenCalledTimes(2);expect(callbacks.invalidate).toHaveBeenCalledTimes(2);expect(changed).toHaveBeenCalledTimes(2);
 mounted.unmount();window.removeEventListener("email-conversation-changed",changed);
});
it("does not starve new-mail reconciliation during a continuous import",()=>{
 const callbacks={ignoreMessage:()=>false,invalidate:vi.fn(),refresh:vi.fn(),connectionChanged:vi.fn()};
 renderHook(()=>useInboxRealtime("owner",true,callbacks));
 act(()=>{for(let i=0;i<20;i++){changes.email_messages({table:"email_messages",eventType:"INSERT",new:{id:"stream-"+i}});vi.advanceTimersByTime(100);}});
 expect(callbacks.refresh.mock.calls.length).toBeGreaterThan(2);
 expect(callbacks.refresh.mock.calls.length).toBeLessThanOrEqual(6);
 act(()=>vi.advanceTimersByTime(700));expect(callbacks.refresh).toHaveBeenCalledTimes(6);
});
it("limits the Projects subscription to matching mail events", () => {
  const callbacks = {
    scope: "projects" as const, ignoreMessage: () => false,
    matchesMessage: (mail: { id?: string }) => mail.id === "linked",
    invalidate: vi.fn(), refresh: vi.fn(), connectionChanged: vi.fn()
  };
  const conversationChanged = vi.fn();
  window.addEventListener("email-conversation-changed", conversationChanged);
  try {
    renderHook(() => useInboxRealtime("owner", true, callbacks));
    expect(Object.keys(changes)).toEqual(["email_messages"]);
    act(() => changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "unrelated" } }));
    expect(callbacks.refresh).not.toHaveBeenCalled();
    act(() => changes.email_messages({ table: "email_messages", eventType: "INSERT", new: { id: "linked" } }));
    expect(callbacks.refresh).toHaveBeenCalledOnce();
    expect(conversationChanged).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("email-conversation-changed", conversationChanged);
  }
});
