import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { observeTodayCard, seeTodayItem, useTodayState, type TodayState } from "./today-state";
const empty = (): TodayState => ({ done: {}, dismissed: {}, cards: {} });
describe("Today New state", () => {
  it("does not mark a seen item New after it leaves and returns to the shortlist", () => {
    let state = observeTodayCard(empty(), "mail", "day", []);
    state = observeTodayCard(state, "mail", "day", ["email:a"]);
    expect(state.cards.mail?.unseen).toEqual(["email:a"]);
    state = seeTodayItem(state, "mail", "email:a");
    state = observeTodayCard(state, "mail", "day", []);
    state = observeTodayCard(JSON.parse(JSON.stringify(state)), "mail", "day", ["email:a"]);
    expect(state.cards.mail?.unseen).toEqual([]);
  });
  it("preserves an unseen item across temporary absence and tracks genuinely new items", () => {
    let state = observeTodayCard(empty(), "mail", "day", []);
    state = observeTodayCard(state, "mail", "day", ["email:a"]);
    state = observeTodayCard(state, "mail", "day", []);
    state = observeTodayCard(state, "mail", "day", ["email:a", "email:b"]);
    expect(state.cards.mail?.unseen).toEqual(["email:a", "email:b"]);
  });
});

it("seeds acknowledged legacy rows and retains that acknowledgment across days", () => {
  let state: TodayState = { done: {}, dismissed: {}, cards: { mail: { day: "yesterday", ids: ["email:a"], unseen: [] } } };
  state = observeTodayCard(state, "mail", "today", []);
  state = observeTodayCard(state, "mail", "tomorrow", ["email:a", "email:b"]);
  expect(state.cards.mail?.unseen).toEqual(["email:b"]);
});

it("does not rewrite shared New state when two views observe different subsets of the same sources",()=>{
 const ids=Array.from({length:8},(_,i)=>`email:${i}`);
 let state=observeTodayCard(empty(),"mail","day",[]);
 state=observeTodayCard(state,"mail","day",ids);
 for(let i=0;i<10;i++)expect(observeTodayCard(state,"mail","day",ids.slice(0,i%2===0?7:8))).toBe(state);
});
it.each(["missing-unseen","stale-acknowledgment"])("retains shared badge knowledge when another tab writes %s",async mode=>{
 const owner=`shared-${mode}`,key=`albarque:today-state:v1:${owner}`,ids=Array.from({length:8},(_,i)=>`email:${i}`);
 const initial:TodayState={done:{},dismissed:{},cards:{mail:{day:"2026-11-09",ids,unseen:ids,seen:[]}}};
 localStorage.setItem(key,JSON.stringify(initial));
 const view=renderHook(()=>useTodayState(owner));
 await waitFor(()=>expect(view.result.current[0]?.cards.mail?.unseen).toHaveLength(8));
 if(mode==="stale-acknowledgment")act(()=>view.result.current[1](current=>seeTodayItem(current,"mail",ids[7])));
 const incoming=mode==="missing-unseen"?{...initial,cards:{mail:{day:"2026-11-09",ids:ids.slice(0,7),unseen:ids.slice(0,7),seen:[]}}}:initial;
 act(()=>{localStorage.setItem(key,JSON.stringify(incoming));window.dispatchEvent(new StorageEvent("storage",{key}));});
 expect(view.result.current[0]?.cards.mail?.unseen).toHaveLength(mode==="missing-unseen"?8:7);
 if(mode==="stale-acknowledgment")expect(view.result.current[0]?.cards.mail?.unseen).not.toContain(ids[7]);
 view.unmount();
});
it("keeps explicit Undo state authoritative while merging card acknowledgments",async()=>{
 const owner="explicit-undo",key=`albarque:today-state:v1:${owner}`;
 const initial:TodayState={done:{task:true},dismissed:{},cards:{mail:{day:"day",ids:["email:a"],unseen:["email:a"]}}};
 localStorage.setItem(key,JSON.stringify(initial));const view=renderHook(()=>useTodayState(owner));
 await waitFor(()=>expect(view.result.current[0]?.done.task).toBe(true));
 act(()=>{localStorage.setItem(key,JSON.stringify({...initial,done:{}}));window.dispatchEvent(new StorageEvent("storage",{key}));});
 expect(view.result.current[0]?.done.task).toBeUndefined();view.unmount();
});
it("does not carry card acknowledgment between owners",async()=>{
 for(const owner of ["owner-a","owner-b"])localStorage.setItem(`albarque:today-state:v1:${owner}`,JSON.stringify({done:{},dismissed:{},cards:{mail:{day:"day",ids:["email:a"],unseen:owner==="owner-a"?[]:["email:a"],seen:owner==="owner-a"?["email:a"]:[]}}}));
 const view=renderHook(({owner})=>useTodayState(owner),{initialProps:{owner:"owner-a"}});
 await waitFor(()=>expect(view.result.current[0]?.cards.mail?.unseen).toEqual([]));
 view.rerender({owner:"owner-b"});await waitFor(()=>expect(view.result.current[0]?.cards.mail?.unseen).toEqual(["email:a"]));view.unmount();
});
it("retains explicit local actions when browser storage is unavailable",async()=>{
 localStorage.removeItem("albarque:today-state:v1:storage-failure");const view=renderHook(()=>useTodayState("storage-failure"));
 await waitFor(()=>expect(view.result.current[0]).toBeDefined());
 const write=vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw new Error("Storage unavailable");});
 try{
  act(()=>view.result.current[1](state=>({...state,done:{task:true}})));
  act(()=>view.result.current[1](state=>({...state,pinned:{task:true}})));
  expect(view.result.current[0]).toMatchObject({done:{task:true},pinned:{task:true}});
 }finally{write.mockRestore();view.unmount();}
});