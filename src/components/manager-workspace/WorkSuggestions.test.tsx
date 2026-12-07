import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { WorkSuggestions } from "./WorkSuggestions";
import { personalAssessment } from "@/lib/work-suggestion-fixture";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
const card={proposalId:"p",mutationId:"t",title:"Send report",summary:"You were asked to send it.",source:{id:"m",sender:"a@example.com",subject:"Report request",receivedAt:"2026-09-05"},packet:{updatedAt:"v1"},destination:"for_you",categories:[{id:"c",name:"Purple"}],assessment:personalAssessment({missingInformation:["Confirm which report version to send."]})};
describe("Work suggestion controls",()=>{
 let calls:Array<{url:string;init?:RequestInit}>;
 let suppressed:boolean;
 beforeEach(()=>{
   calls=[];suppressed=false;
   vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{
     calls.push({url,init});
     if(url==="/api/work/suggestion-settings"){
       if(init?.method==="PUT"){
         const command=JSON.parse(String(init.body));suppressed=command.mode==="off";
         return {ok:true,json:async()=>({undo:{...command,mode:null}})};
       }
       return {ok:true,json:async()=>({preferences:{globalMode:"balanced",rules:[]},categories:[{id:"c",name:"Purple"}],visibility:{categories:{c:true},showUncategorized:true}})};
     }
     if(init?.method==="PATCH") return {ok:true,json:async()=>({packet:{}})};
     return {ok:true,json:async()=>({suggestions:suppressed?[]:[card],counts:{for_you:suppressed?0:1,consider:0},categories:[{id:"c",name:"Purple"}],page:1,hasMore:false,pendingAnalysis:0,suppressed:{},rejected:[]})};
   }));
 });
 it("browses sections and categories using server filters",async()=>{
    renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
   await screen.findByRole("button",{name:"Send report"});
   expect(screen.queryByRole("tab")).not.toBeInTheDocument();
   expect(calls.some(c=>c.url.includes("destination=all"))).toBe(true);
   fireEvent.click(screen.getByRole("button",{name:"Purple"}));
   await waitFor(()=>expect(calls.some(c=>c.url.includes("category=c"))).toBe(true));
 });
 it("opens evidence, suppresses a sender immediately, and undoes it",async()=>{
   const preview=vi.fn();
    renderWithIntl(<WorkSuggestions onPreview={preview} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
   await screen.findByRole("button",{name:"Send report"});
   fireEvent.click(screen.getByRole("button",{name:"Send report"}));
   fireEvent.click(screen.getByText("Why this suggestion?"));
   fireEvent.click(screen.getAllByRole("button",{name:"View source"}).at(-1)!);
   expect(preview).toHaveBeenCalledWith(expect.objectContaining({mutationId:"t"}),"m");
fireEvent.click(screen.getByText("More options"));
    fireEvent.click(screen.getByRole("button",{name:"Suppress this sender"}));
   await waitFor(()=>expect(screen.queryByRole("button",{name:"Send report"})).not.toBeInTheDocument());
   fireEvent.click(screen.getByRole("button",{name:"Undo"}));
   await screen.findByRole("button",{name:"Send report"});
 });
 it("makes the all-senders scope visible before saving a type rule",async()=>{
    renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
   await screen.findByRole("button",{name:"Send report"});
   fireEvent.click(screen.getByRole("button",{name:"Send report"}));
fireEvent.click(screen.getByText("More options"));
    fireEvent.click(screen.getByRole("button",{name:"Suppress this email type"}));
   expect(screen.getByRole("group",{name:"Confirm suppression"})).toHaveTextContent("Suppress future");
   expect(calls.filter(c=>c.init?.method==="PUT")).toHaveLength(0);
 });
 it("dismissal only resolves the selected mutation and never changes preferences",async()=>{
    renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
await screen.findByRole("button",{name:"Dismiss \"Send report\""});
    fireEvent.click(screen.getByRole("button",{name:"Dismiss \"Send report\""}));
   await waitFor(()=>expect(calls.some(c=>c.init?.method==="PATCH")).toBe(true));
   expect(calls.filter(c=>c.init?.method==="PUT")).toHaveLength(0);
 });
 it("opens help without starting generation or accepting, then starts only explicit help", async () => {
   const help = vi.fn();
   renderWithIntl(<WorkSuggestions onHelp={help} onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()} />, {locale:"en"});
   fireEvent.click(await screen.findByRole("button", {name:"Send report"}));
   expect(screen.getByRole("dialog", {name:"Send report"})).toBeInTheDocument();
   expect(help).not.toHaveBeenCalled();
   expect(calls.some(c => c.init?.method === "PATCH")).toBe(false);
   fireEvent.click(screen.getByRole("button", {name:"Help me prepare"}));
   expect(help).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({mutationId:"t", source:card.source}));
   expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
 });
 it("guards rapid acceptance and sends the original version checks", async () => {
   const added = vi.fn().mockResolvedValue(undefined);
   renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={added} onRejectedChange={vi.fn()} />, {locale:"en"});
   fireEvent.click(await screen.findByRole("button", {name:"Send report"}));
   const accept = screen.getByRole("button", {name:'Add "Send report" to your todos'});
   fireEvent.click(accept); fireEvent.click(accept);
   await waitFor(() => expect(added).toHaveBeenCalledTimes(1));
   expect(calls.filter(c => c.init?.method === "PATCH")).toHaveLength(1);
   expect(JSON.parse(String(calls.find(c => c.init?.method === "PATCH")!.init!.body))).toMatchObject({mutationId:"t",action:"accept",expectedUpdatedAt:"v1"});
 });

});

it("refreshes pending analysis automatically and stops once it completes", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({suggestions:[],counts:{for_you:0,consider:0},pendingAnalysis:96})})
    .mockResolvedValue({ok:true,json:async()=>({suggestions:[card],counts:{for_you:1,consider:0},pendingAnalysis:0})});
  const settingsResponse={ok:true,json:async()=>({preferences:{globalMode:"balanced",rules:[]},categories:[],visibility:{categories:{},showUncategorized:true}})};
  vi.stubGlobal("fetch",vi.fn((url:string)=>url.includes("suggestion-settings")?Promise.resolve(settingsResponse):fetcher(url)));
  const view = renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
  try {
    await act(async()=>{ await Promise.resolve(); });
    expect(screen.getByText("Suggestions are still being analyzed.")).toBeInTheDocument();
    await act(async()=>{ await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole("button",{name:"Send report"})).toBeInTheDocument();
    await act(async()=>{ await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); vi.useRealTimers(); }
});

it("explains missing runtime credentials and pauses automatic retries", async () => {
  vi.useFakeTimers();
  const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({suggestions:[],counts:{for_you:0,consider:0},pendingAnalysis:96,analysisIssue:"runtime_credentials"})});
  const settingsResponse={ok:true,json:async()=>({preferences:{globalMode:"balanced",rules:[]},categories:[],visibility:{categories:{},showUncategorized:true}})};
  vi.stubGlobal("fetch",vi.fn((url:string)=>url.includes("suggestion-settings")?Promise.resolve(settingsResponse):fetcher(url)));
  const view=renderWithIntl(<WorkSuggestions onPreview={vi.fn()} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>, { locale: "en" });
  try {
    await act(async()=>{await Promise.resolve();});
    expect(screen.getByRole("alert")).toHaveTextContent("The suggestion service is missing credentials. Check the AI provider in Settings.");
    await act(async()=>{await vi.advanceTimersByTimeAsync(90_000);});
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {view.unmount();vi.useRealTimers();}
});


it("shows action, interpretation, quoted source and missing inputs without executing",async()=>{
 const assessment=personalAssessment({missingInformation:["Confirm the report version."]});
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>({ok:true,json:async()=>url.includes("suggestion-settings")?{preferences:{globalMode:"balanced",rules:[]},categories:[],visibility:{categories:{},showUncategorized:true}}:{suggestions:[{...card,assessment}],counts:{for_you:1,consider:0},page:1,hasMore:false}})));
 const preview=vi.fn(),help=vi.fn();
 renderWithIntl(<WorkSuggestions onPreview={preview} onHelp={help} onTaskAdded={vi.fn()} onRejectedChange={vi.fn()}/>,{locale:"en"});
 fireEvent.click(await screen.findByRole("button",{name:"Send report"}));
 const evidence=screen.getByRole("region",{name:"Why this suggestion?"});
 expect(evidence).toHaveTextContent("Send the project report");
 expect(evidence).toHaveTextContent("Alex, please send your report.");
 expect(evidence).toHaveTextContent("Confirm the report version.");
 expect(evidence).toHaveTextContent("Manager’s interpretation is a suggestion");
 expect(evidence).toHaveTextContent("No deadline supported");
 expect(help).not.toHaveBeenCalled();expect(preview).not.toHaveBeenCalled();
 fireEvent.click(evidence.querySelector('button')!);
 expect(preview).toHaveBeenCalledWith(expect.objectContaining({mutationId:"t"}),"m");
});
