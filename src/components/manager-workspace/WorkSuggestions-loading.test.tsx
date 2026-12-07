import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en.json";
import { personalAssessment } from "@/lib/work-suggestion-fixture";
import { WorkSuggestions } from "./WorkSuggestions";
const settings = { preferences:{globalMode:"balanced",rules:[]}, categories:[{id:"github",name:"GitHub"},{id:"vercel",name:"Vercel"}], visibility:{categories:{github:false,vercel:true},showUncategorized:true} };
const suggestion = {proposalId:"p",mutationId:"m",title:"Review deployment",summary:"Check the build",assessedAt:"v1",packet:{updatedAt:"v1"},source:{id:"email",sender:"Vercel",subject:"Deployment",receivedAt:"2026-09-09"},categories:[{id:"vercel",name:"Vercel"}],destination:"for_you",assessment:personalAssessment()};
const result = {suggestions:[suggestion],counts:{for_you:1,consider:0},categories:[],hasUncategorized:false,page:1,hasMore:false};
const response=(body:unknown)=>new Response(JSON.stringify(body));
function mount(){render(<NextIntlClientProvider locale="en" messages={messages}><WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/></NextIntlClientProvider>);}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("Work suggestion loading and defaults",()=>{
 it("loads the complete category catalog before the slow suggestion response",async()=>{
  let finish!:(value:Response)=>void;
  const fetcher=vi.fn((url:string)=>url.includes("suggestion-settings")?Promise.resolve(response(settings)):new Promise<Response>(resolve=>finish=resolve));vi.stubGlobal("fetch",fetcher);
  mount();
  expect(await screen.findByRole("button",{name:"Vercel"})).toBeVisible();
  expect(screen.queryByRole("button",{name:"Uncategorized"})).not.toBeInTheDocument();
  expect(screen.getByRole("status",{name:"Loading suggestions…"})).toBeInTheDocument();
  expect(fetcher.mock.calls.some(([url])=>url.includes("category=default"))).toBe(true);
  await act(async()=>finish(response(result)));
  expect(await screen.findByText("Review deployment")).toBeVisible();
 });
 it("retains cards during refresh and recovers from a refresh failure",async()=>{
  let finish!:(value:Response)=>void;let calls=0;
  vi.stubGlobal("fetch",vi.fn((url:string)=>url.includes("suggestion-settings")?Promise.resolve(response(settings)):++calls===1?Promise.resolve(response(result)):new Promise<Response>(resolve=>finish=resolve)));
  mount();await screen.findByText("Review deployment");
  fireEvent.focus(window);
  expect(screen.getByText("Review deployment")).toBeVisible();
  await act(async()=>finish(new Response(JSON.stringify({error:"Temporary outage"}),{status:503})));
  expect(screen.getByText("Review deployment")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Temporary outage");
  fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  await act(async()=>finish(response(result)));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
 });
 it("aborts obsolete filters and ignores their responses",async()=>{
  const pending:Array<{url:string;signal:AbortSignal;finish:(value:Response)=>void}>=[];
  vi.stubGlobal("fetch",vi.fn((url:string,init?:RequestInit)=>url.includes("suggestion-settings")?Promise.resolve(response(settings)):new Promise<Response>(finish=>pending.push({url,signal:init!.signal as AbortSignal,finish}))));
  mount();await screen.findByRole("button",{name:"Vercel"});
  fireEvent.click(screen.getByRole("button",{name:"GitHub"}));
  fireEvent.click(screen.getByRole("button",{name:"Vercel"}));
  expect(pending[0].signal.aborted).toBe(true);expect(pending[1].signal.aborted).toBe(true);
  await act(async()=>pending[2].finish(response(result)));
  await act(async()=>pending[1].finish(response({...result,suggestions:[{...suggestion,title:"Stale GitHub item"}]})));
  expect(screen.getByText("Review deployment")).toBeVisible();expect(screen.queryByText("Stale GitHub item")).not.toBeInTheDocument();
 });
 it("saves visibility independently from suppression modes",async()=>{
  const fetcher=vi.fn((url:string,init?:RequestInit)=>Promise.resolve(response(url.includes("suggestion-settings")?init?.method==="PUT"?{visibilitySaved:true}:settings:result)));vi.stubGlobal("fetch",fetcher);
  mount();await screen.findByText("Review deployment");
  fireEvent.click(screen.getByRole("button",{name:"Settings"}));
  const github=await screen.findByRole("checkbox",{name:/GitHub/});expect(github).not.toBeChecked();fireEvent.click(github);
  await waitFor(()=>expect(fetcher.mock.calls.some(([,init])=>init?.body===JSON.stringify({scope:"visibility",categoryId:"github",visible:true}))).toBe(true));
 });
});
