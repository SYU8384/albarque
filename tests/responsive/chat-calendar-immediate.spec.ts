import {test,expect} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
test.use({timezoneId:"Asia/Tokyo"});
let script:string;const css=readFileSync("src/app/globals.css","utf8")+readFileSync("src/components/manager-workspace/chat-saved-context.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React,{useState} from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";
import{ManagerChatRunsProvider,useManagerChatRuns}from"./src/components/manager-workspace/use-manager-chat-runs";
import{CalendarRouteSurface}from"./src/components/manager-workspace/CalendarRouteSurface";
import{ChatSavedContext}from"./src/components/manager-workspace/ChatSavedContext";
import{applyChatWorkspaceChanges}from"./src/lib/chat-workspace-changes";
import{calendarSchemePreset}from"./src/lib/calendar-scheme";
import{initialWorkspace}from"./src/lib/sample-workspace";
import en from"./messages/en.json";import ja from"./messages/ja.json";import zh from"./messages/zh-CN.json";
const date=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()+86400000)),item={id:"saved-seito",title:"Meet Seito",kind:"other",startsAt:date+"T12:00:00Z",allDay:true,updatedAt:new Date().toISOString()};
let admitted=false,polls=0;window.receipts=0;window.googleDone=false;
const run={id:"run",conversationId:"chat",clientTurnId:"stable",status:"running",updatedAt:item.updatedAt,retryable:false};
window.fetch=async(url,options)=>{const path=String(url);if(path.includes("chat-runs")){if(options?.method==="POST"){admitted=true;return Response.json({run});}if(admitted)polls++;return Response.json({runs:admitted?[{...run,...(polls>=2?{workspaceChanges:{calendarItems:[item],contacts:[]}}:{})}]:[]});}if(path.includes("scheme"))return Response.json({scheme:calendarSchemePreset("simple"),version:null,legacyVersion:null,source:"default"});return Response.json({connected:false,reauthRequired:false,events:[],eventColors:[]});};
function Chat({showCalendar}){const runs=useManagerChatRuns();return <><button onClick={()=>runs.enqueue({mode:"chat",conversationId:"chat",clientTurnId:"stable",userMessage:"Put Seito in my calendar"})}>Send calendar request</button><span data-testid="run-status">{runs.active("chat")?"Google sync still running":"Idle"}</span><button onClick={showCalendar}>Open Calendar immediately</button></>;}
function App(){const[workspace,setWorkspace]=useState({...initialWorkspace,calendarItems:[],contacts:[],tasks:[]}),[calendar,setCalendar]=useState(false);window.fixtureManager={workspace,userId:"owner",calendarForm:{title:"",startsAt:"",endsAt:"",allDay:false,location:"",notes:""},startNewCalendarItem:()=>{},editCalendarItem:()=>{},setCalendarForm:()=>{}};return <ManagerChatRunsProvider onWorkspaceChanges={changes=>{window.receipts++;setWorkspace(current=>applyChatWorkspaceChanges(current,changes));}}>{calendar?<CalendarRouteSurface/>:<Chat showCalendar={()=>setCalendar(true)}/>}<div data-testid="committed-count">{workspace.calendarItems.length}</div>{workspace.calendarItems.length?<ChatSavedContext message={{id:"receipt",role:"assistant",body:"Saved",calendarReceipt:{items:workspace.calendarItems,sync:[],timeUnspecified:true},personProposal:{id:"person",label:"Seito"}}}/>:null}</ManagerChatRunsProvider>;}
const locale=document.documentElement.lang;createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="ja"?ja:locale==="zh-CN"?zh:en} timeZone="Asia/Tokyo"><App/></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"empty",".module.css":"empty"},define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},plugins:[{name:"fixture",setup(b){b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"manager",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:args.path==="navigation"?'export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/calendar";':'export const useManagerWorkspace=()=>window.fixtureManager;export const useOptionalManagerWorkspace=useManagerWorkspace;'}));}}]});script=result.outputFiles[0].text;
});
for(const locale of ["en","ja","zh-CN"])for(const width of [390,1280])test(`saved chat event immediately reaches local Calendar ${locale} ${width}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));await page.setViewportSize({width,height:850});
 await page.setContent(`<html lang="${locale}" data-theme="${width===390?"dark":"light"}"><style>${css}</style><div id="root"></div></html>`);await page.addScriptTag({content:script});
 await page.getByRole("button",{name:"Send calendar request"}).click();await expect(page.getByTestId("run-status")).toHaveText("Google sync still running");
 // Phones show the month as a date picker: the saved event is a dot on its day, and the
 // day agenda names it. Wider screens show the titled month chip.
 const saved=width>680?page.locator(".om-month-event").filter({hasText:"Meet Seito"}):page.locator(".om-month-day-dot");
 const started=performance.now();await page.getByRole("button",{name:"Open Calendar immediately"}).click();
 await expect(saved).toHaveCount(1,{timeout:2200});expect(performance.now()-started).toBeLessThan(2200);
 await expect(page.getByTestId("committed-count")).toHaveText("1");expect(await page.evaluate(()=>(window as unknown as {googleDone:boolean}).googleDone)).toBe(false);
 await page.waitForTimeout(850);await expect(saved).toHaveCount(1);expect(await page.evaluate(()=>(window as unknown as {receipts:number}).receipts)).toBe(1);
 if(width<=680){await page.locator(".om-month-day-button").filter({has:page.locator(".om-month-day-dot")}).click();await expect(page.locator(".om-calendar-mobile-agenda-item").filter({hasText:"Meet Seito"})).toHaveCount(1);}
 await expect(page.locator(".om-chat-saved-card")).toHaveCount(2);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("saved-local-calendar.png")});await page.locator(".om-chat-saved-context").scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("chat-receipts.png")});
});