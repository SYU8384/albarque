import {test,expect} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
const css=readFileSync("src/app/globals.css","utf8");
for(const locale of ["en","zh-CN"])for(const width of [390,1280])for(const theme of ["light","dark"]){
 test("memory notebook "+locale+" "+width+" "+theme,async({page},info)=>{
  const source=[
  'import React from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";',
  'import{MemoryNotebook}from"./src/components/manager-workspace/MemoryNotebook";import messages from"./messages/'+locale+'.json";',
  'const entry=(id,title,body,section="durable_memory")=>({id,topicTitle:title,bodyMd:body,revision:1,section,status:"active",firstObservedAt:"2026-01-01",sourceLabel:"Verified source",reconciliation:{sources:[{sourceLabel:"Source message",evidenceQuote:"Original evidence"}]}});',
  'const entries=[entry("profile","About Wen","Doctoral student in urban studies.","user_profile"),entry("preference","Writing style","Prefers concise, source-linked responses.","preferences"),entry("seminar","Hollin seminars","Attends urban studies seminars. "+("Additional retained seminar context. ".repeat(12))),entry("paper","Research projects","Researches institutional change.")];',
  'const notebook={revision:1,groups:[{id:"study",title:"Research & study",position:0}],members:[{entryId:"seminar",groupId:"study",revision:1},{entryId:"paper",groupId:"study",revision:1}]};',
  'window.requests=[];window.fetch=async(url,init)=>{window.requests.push({url,body:init?.body?JSON.parse(init.body):null});return new Response("{}");};',
  'createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="'+locale+'" messages={messages}><MemoryNotebook entries={entries} notebook={notebook} busy={false} automaticEntryIds={[]} highlightedEntryIds={[]} onPatch={async()=>{}} onReload={async()=>{}}/></NextIntlClientProvider>);'
  ].join("\n");
  const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:source},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"}});
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.setViewportSize({width,height:900});
  await page.setContent('<style>'+css+'</style><main class="om-main-scroll" style="height:900px;padding:24px;max-width:1100px;margin:auto" id="root"></main>');
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
  await page.addScriptTag({content:result.outputFiles[0].text});
  await expect(page.getByRole("heading",{name:"Hollin seminars",exact:true})).toBeVisible();
  expect(await page.locator(".om-notebook-group").evaluateAll(nodes=>nodes.map(n=>n.id))).toEqual(["memory-group-user_profile","memory-group-preferences","memory-group-study"]);
  await page.screenshot({path:info.outputPath("memory-notebook-overview.png"),fullPage:true});
  const search=page.getByRole("searchbox");await search.fill("institutional");
  await expect(page.getByRole("heading",{name:"Hollin seminars",exact:true})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"Research projects",exact:true})).toBeVisible();
  await search.fill("");
  if(width===390){
   await page.getByRole("button",{name:locale==="en"?"Contents":"目录",exact:true}).click();
   const dialog=page.getByRole("dialog");await expect(dialog).toBeVisible();
   await dialog.getByRole("button",{name:locale==="en"?"Expand Research & study":"展开Research & study"}).click();
   await dialog.getByRole("link",{name:"Hollin seminars",exact:true}).click();
   await expect(dialog).toHaveCount(0);
  }else {await page.locator(".om-notebook-contents").getByRole("button",{name:locale==="en"?"Expand Research & study":"展开Research & study"}).click();await page.locator(".om-notebook-contents").getByRole("link",{name:"Hollin seminars",exact:true}).click();}
  const seminar=page.locator("#memory-topic-seminar");
  await expect(seminar.locator(".om-memory-markdown")).toBeVisible();
  await expect(seminar).toBeFocused();
  await seminar.getByText(locale==="en"?"Sources & actions":"来源与操作",{exact:true}).click();
  await expect(seminar.getByText("Original evidence",{exact:true})).toBeVisible();
  await expect(seminar.getByRole("combobox")).toHaveValue("study");
  await seminar.getByRole("combobox").selectOption("preferences");
  expect(await page.evaluate(()=>(window as unknown as {requests:{body:unknown}[]}).requests[0].body)).toMatchObject({expectedRevision:1,edit:{action:"move",entryId:"seminar",entryRevision:1,groupId:"preferences"}});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("memory-notebook.png"),fullPage:true});
  expect(errors).toEqual([]);
 });
}
