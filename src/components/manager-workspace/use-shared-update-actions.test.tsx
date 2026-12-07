import {beforeEach,expect,it,vi} from "vitest";
import {act,renderHook,waitFor} from "@testing-library/react";
const owner=vi.hoisted(()=>({id:"first"}));
vi.mock("./ManagerWorkspaceProvider",()=>({useManagerWorkspace:()=>({userId:owner.id})}));
import {useSharedUpdateActions} from "./use-shared-update-actions";
import type {ChatMessage} from "@/lib/types";
const messages=[{id:"news",role:"assistant",body:"",proactive:{sourceMessageId:"email"}}] as ChatMessage[];
beforeEach(()=>{owner.id="first";});
it("clears prior-owner outcomes immediately and ignores a late response",async()=>{
 let finish!:(response:Response)=>void;
 vi.stubGlobal("fetch",vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;})).mockResolvedValue(new Response(JSON.stringify({actions:[],hiddenMessageIds:[]}))));
 const view=renderHook(()=>useSharedUpdateActions(messages));
 owner.id="second";view.rerender();expect(view.result.current.actions).toEqual([]);
 await act(async()=>finish(new Response(JSON.stringify({actions:[{id:"private-first"}],hiddenMessageIds:[]}))));
 await waitFor(()=>expect(view.result.current.ready).toBe(true));expect(view.result.current.actions).toEqual([]);
});
it("offers a retry after a lookup failure without treating it as an action",async()=>{
 const fetcher=vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(new Response(JSON.stringify({actions:[],hiddenMessageIds:[]})));
 vi.stubGlobal("fetch",fetcher);const view=renderHook(()=>useSharedUpdateActions(messages));
 await waitFor(()=>expect(view.result.current.error).toBe(true));
 expect(view.result.current.knownMessageIds).toEqual([]);
 act(()=>view.result.current.refresh());await waitFor(()=>expect(view.result.current.ready).toBe(true));
 expect(fetcher.mock.calls.every(([,init])=>!init.method)).toBe(true);
});

it("does not resurrect hidden publications when a later action lookup fails",async()=>{
 const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({actions:[],hiddenMessageIds:["u"]}))).mockRejectedValueOnce(new Error("offline"));
 vi.stubGlobal("fetch",fetcher);const view=renderHook(()=>useSharedUpdateActions(messages));
 await waitFor(()=>expect(view.result.current.ready).toBe(true));expect(view.result.current.hiddenMessageIds).toEqual(["u"]);
 act(()=>view.result.current.refresh());await waitFor(()=>expect(view.result.current.error).toBe(true));
 expect(view.result.current.hiddenMessageIds).toEqual(["u"]);
});
