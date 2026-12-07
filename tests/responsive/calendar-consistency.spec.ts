import {expect,test} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string,componentCss="";
const css=readFileSync("src/app/globals.css","utf8")+"\n"+readFileSync("src/components/manager-workspace/updates-highlight.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {UpdateCalendarComparison} from "./src/components/manager-workspace/UpdateCalendarComparison";
import {ToastProvider,useOptionalToast} from "./src/components/primitives/Toast";
const locale=new URLSearchParams(location.search).get("locale")||"en";
const comparison={key:"duplicate:a|b",retainedId:"a",fields:[],preserveNotes:"SS reserved seating. Estimated finish.\\n\\nOriginal ticket receipt",schemeVersion:"v1",manualColor:true,suggestedCategory:"Personal & leisure",suggestedColorId:"3",warnings:["estimated_end","different_reminders","date_only_copy"],events:[
{id:"a",title:"Jason Mraz concert — Tokyo Garden Theater",startsAt:"2026-11-10T19:00:00+09:00",endsAt:"2026-11-10T21:30:00+09:00",allDay:false,location:"Tokyo Garden Theater (Ariake Hall), Koto",notes:"SS reserved seating. The 2.5-hour block is estimated.",colorId:"10",manualColor:true,reminders:{useDefault:true},canEdit:true,canDelete:true},
{id:"b",title:"Jason Mraz",startsAt:"2026-11-10",endsAt:"2026-11-11",allDay:true,location:"Tokyo Garden Theater (Ariake Hall)",notes:"Original ticket receipt",reminders:{useDefault:false,overrides:[{method:"popup",minutes:30}]},canEdit:false,canDelete:true,htmlLink:"https://www.google.com/calendar/event?eid=fixture"}]};
const preview={title:"Jason Mraz",retainedId:"a",startsAt:comparison.events[0].startsAt,endsAt:comparison.events[0].endsAt,allDay:false,location:comparison.events[0].location,details:[{kind:"seat",text:"SS Reserve",sourceId:"a",quote:"SS Reserve"}],notes:"SS Reserve\\n\\nOriginal ticket receipt",links:[],reminders:{useDefault:false,overrides:[{method:"popup",minutes:30}]},estimatedEnd:true,removedIds:["b"]};
window.requests=[];window.fetch=async(url,init)=>{const body=init?.body?JSON.parse(init.body):{};window.requests.push(body);if(body.action==="apply"||body.action==="keep_both"){window.approval=body;return Response.json({status:"completed"});}return Response.json({comparison,preview,previewKey:"merge-preview:v1:"+"a".repeat(64),previewRevision:"draft-digest",revision:"reviewed-version",dismissed:false});};
function Review(){const[open,setOpen]=useState(true),{toast}=useOptionalToast();return open?<UpdateCalendarComparison id="fixture" disabled={false} onAsk={question=>{window.question=question;}} onComplete={()=>{toast({tone:"success",body:"Combined into one event.",durationMs:4000});setOpen(false);}}/>:<p>Schedule</p>;}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={{common:{dismissNotification:"Dismiss notification"}}}><ToastProvider><main style={{maxWidth:760,margin:"auto",padding:16}}><p>Your concert appears twice. The timed entry includes more detail; its finish is an estimate.</p><Review/></main></ToastProvider></NextIntlClientProvider>);
`},bundle:true,write:false,outdir:"out",loader:{".css":"css"},platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"}});
 script=result.outputFiles.find(f=>f.path.endsWith(".js"))!.text;componentCss=result.outputFiles.find(f=>f.path.endsWith(".css"))?.text??"";
});
for(const locale of ["en","ja","zh-CN"])for(const width of [390,1280])for(const dark of [false,true]){
 test("calendar comparison "+locale+" "+width+" "+(dark?"dark":"light"),async({page})=>{
  await page.setViewportSize({width,height:1000});
  await page.route("https://calendar-review.fixture/**",route=>route.fulfill({contentType:"text/html",body:'<html '+(dark?'data-theme="dark"':'')+'><style>'+css+componentCss+'</style><div id="root"></div></html>'}));
  await page.goto("https://calendar-review.fixture/?locale="+locale);await page.addScriptTag({content:script});
  const apply=page.getByRole("button",{name:locale==="ja"?"1件にまとめる":locale==="zh-CN"?"合并为一条日程":"Combine into one event",exact:true});
  await expect(apply).toBeEnabled();await expect(page.getByRole("article").getByText("SS Reserve",{exact:true})).toBeVisible();
  await expect(page.getByText(locale==="ja"?"終了は目安":locale==="zh-CN"?"结束时间为估计值":"Estimated finish",{exact:true})).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);await expect(page.getByText("Original ticket receipt",{exact:true}).first()).not.toBeVisible();
  expect(await page.evaluate(()=>(window as any).requests.map((r:any)=>r.action))).toEqual(["prepare"]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const revise=page.getByRole("button",{name:locale==="ja"?"修正する":locale==="zh-CN"?"修改":"Revise",exact:true});await revise.click();
  expect(await page.evaluate(()=>(window as any).question)).toBeTruthy();expect(await page.evaluate(()=>(window as any).approval)).toBeUndefined();
  if(locale==="en"&&width===390&&!dark)await page.screenshot({path:"artifacts/previews/calendar-merge-mobile.png",fullPage:true});
  if(locale==="ja"&&width===1280&&!dark)await page.screenshot({path:"artifacts/previews/calendar-merge-desktop.png",fullPage:true});
  await apply.click();await expect.poll(()=>page.evaluate(()=>(window as any).approval?.previewRevision)).toBe("draft-digest");
  expect(await page.evaluate(()=>(window as any).approval)).toMatchObject({action:"apply",previewKey:"merge-preview:v1:"+"a".repeat(64),retainedId:"a",applyColor:false,acknowledgeReminders:true});
  await expect(page.getByRole("region",{name:locale==="ja"?"まとめる予定のプレビュー":locale==="zh-CN"?"合并日程预览":"Combined event preview"})).toHaveCount(0);await expect(page.getByRole("status")).toContainText("Combined into one event.");
 });
}
