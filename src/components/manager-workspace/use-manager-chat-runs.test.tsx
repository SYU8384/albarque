import {act,cleanup,renderHook,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,it,expect,vi} from "vitest";
import {useManagerChatRuns} from "./use-manager-chat-runs";
const running={id:"run",conversationId:"chat",clientTurnId:"stable",status:"running",updatedAt:"2026-10-21T01:00:00Z",retryable:false};
const response=(runs:unknown[])=>new Response(JSON.stringify({runs}));
beforeEach(()=>vi.stubGlobal("fetch",vi.fn().mockImplementation(async()=>response([running]))));
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
it("recovers active work when the chat component remounts",async()=>{
 const first=renderHook(useManagerChatRuns);await waitFor(()=>expect(first.result.current.active("chat")?.id).toBe("run"));first.unmount();
 const second=renderHook(useManagerChatRuns);await waitFor(()=>expect(second.result.current.active("chat")?.id).toBe("run"));expect(second.result.current.active("other")).toBeUndefined();
});
it("keeps a running result through status transport failure and reconnects on focus",async()=>{
 const hook=renderHook(useManagerChatRuns);await waitFor(()=>expect(hook.result.current.active("chat")).toBeTruthy());
 vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));act(()=>window.dispatchEvent(new Event("focus")));
 await waitFor(()=>expect(hook.result.current.refreshFailed).toBe(true));expect(hook.result.current.active("chat")).toBeTruthy();
 vi.mocked(fetch).mockResolvedValueOnce(response([{...running,status:"succeeded",updatedAt:"2026-10-21T01:01:00Z"}]));act(()=>window.dispatchEvent(new Event("online")));
 await waitFor(()=>expect(hook.result.current.active("chat")).toBeUndefined());expect(hook.result.current.refreshFailed).toBe(false);
});
it("ignores a late polling response after the view is unmounted",async()=>{
 let finish!:(r:Response)=>void;vi.mocked(fetch).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const hook=renderHook(useManagerChatRuns);hook.unmount();await act(async()=>finish(response([running])));expect(hook.result.current.runs).toEqual([]);
});

it("checks a newly accepted run immediately after an overlapping list request", async () => {
  let finishList!: (result: Response) => void;
  const finishedRun = { ...running, status: "succeeded", updatedAt: "2026-10-21T01:01:00Z" };
  const fetchMock = vi.mocked(fetch);
  fetchMock.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve; }));
  fetchMock.mockResolvedValueOnce(Response.json({ run: running }));
  fetchMock.mockResolvedValueOnce(response([finishedRun]));

  const hook = renderHook(useManagerChatRuns);
  await act(async () => {
    await hook.result.current.enqueue({ mode: "chat", conversationId: "chat", clientTurnId: "stable", userMessage: "Hello", clientTimeZone: "UTC" });
  });
  expect(hook.result.current.active("chat")?.id).toBe("run");
  await act(async () => finishList(response([])));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(hook.result.current.runs).toEqual([finishedRun]);
});

it("publishes committed calendar rows before a still-running Google sync finishes",async()=>{
 const onChanges=vi.fn();const calendarItems=[{id:"saved",title:"Meet Seito",kind:"other",startsAt:"2026-11-09T12:00:00Z",allDay:true,updatedAt:"2026-11-08T01:00:00Z"}];
 vi.mocked(fetch).mockResolvedValueOnce(response([{...running,workspaceChanges:{calendarItems,contacts:[]}}]));
 const hook=renderHook(()=>useManagerChatRuns(onChanges));
 await waitFor(()=>expect(onChanges).toHaveBeenCalledWith({calendarItems,contacts:[]}));
 expect(hook.result.current.active("chat")).toBeTruthy();
});
it("does not resurrect an event from an old succeeded receipt on initial mount",async()=>{
 const onChanges=vi.fn();vi.mocked(fetch).mockResolvedValueOnce(response([{...running,status:"succeeded",workspaceChanges:{calendarItems:[{id:"deleted"}],contacts:[]}}]));
 const hook=renderHook(()=>useManagerChatRuns(onChanges));await waitFor(()=>expect(hook.result.current.runs).toHaveLength(1));expect(onChanges).not.toHaveBeenCalled();
});
it("deduplicates receipts and rejects an older poll after a newer result",async()=>{
 const onChanges=vi.fn(),changes={calendarItems:[],contacts:[]};vi.mocked(fetch).mockResolvedValueOnce(response([{...running,workspaceChanges:changes}]));
 const hook=renderHook(()=>useManagerChatRuns(onChanges));await waitFor(()=>expect(onChanges).toHaveBeenCalledTimes(1));
 vi.mocked(fetch).mockResolvedValueOnce(response([{...running,workspaceChanges:changes}]));act(()=>window.dispatchEvent(new Event("focus")));await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));expect(onChanges).toHaveBeenCalledTimes(1);
});
it("pauses idle hidden polling and refreshes immediately on return", async () => {
 vi.useFakeTimers(); const visible=vi.spyOn(document,"hidden","get").mockReturnValue(false);
 vi.mocked(fetch).mockResolvedValue(response([]));
 const hook=renderHook(useManagerChatRuns);
 await act(async()=>{}); expect(fetch).toHaveBeenCalledTimes(1);
 visible.mockReturnValue(true); act(()=>document.dispatchEvent(new Event("visibilitychange")));
 await act(async()=>{await vi.advanceTimersByTimeAsync(90_000);});
 expect(fetch).toHaveBeenCalledTimes(1);
 visible.mockReturnValue(false); await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
 expect(fetch).toHaveBeenCalledTimes(2); hook.unmount();
});

it("keeps hidden active runs updating, then pauses after completion", async () => {
 vi.useFakeTimers();vi.spyOn(document,"hidden","get").mockReturnValue(true);
 vi.mocked(fetch).mockResolvedValueOnce(response([running])).mockResolvedValue(response([{...running,status:"succeeded",updatedAt:"2026-10-21T01:01:00Z"}]));
 const hook=renderHook(useManagerChatRuns);await act(async()=>{});
 await act(async()=>{await vi.advanceTimersByTimeAsync(10_000);});
 expect(fetch).toHaveBeenCalledTimes(2);expect(hook.result.current.active("chat")).toBeUndefined();
 await act(async()=>{await vi.advanceTimersByTimeAsync(90_000);});expect(fetch).toHaveBeenCalledTimes(2);hook.unmount();
});