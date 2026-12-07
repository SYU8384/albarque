import {expect,test} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
const css=readFileSync("src/app/globals.css","utf8");
for(const locale of ["en","zh-CN"])for(const width of [390,1280])test(`language names ${locale} ${width}px`,async({page},info)=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';
import {ContactProposalFields} from './src/components/manager-workspace/ContactProposalFields';import {RelationshipCard} from './src/components/relationships/RelationshipCard';import {RelationshipsObjectList} from './src/components/relationships/RelationshipsObjectList';import messages from './messages/${locale}.json';
const contact={id:'fixture',label:'Language Fixture',localizedLabels:{en:'Language Fixture',ja:'検証用氏名','zh-CN':'测试姓名'},kind:'collaborator',status:'active',notes:'',updatedAt:'v1'};
const packet={id:'p',updatedAt:'v1',mutations:[{id:'m',kind:'create_contact',contact,evidence:['Language Fixture (検証用氏名) is a recurring advisor.']}]};
window.fetch=async()=>new Response(JSON.stringify({error:'CONTACT_STALE_REVIEW'}),{status:409});
function App(){const[open,setOpen]=useState(true);const[query,setQuery]=useState('');return <><RelationshipCard contact={contact} onOpen={()=>{}} onPatchColor={()=>{}}/><input type='search' aria-label='Search contacts' value={query} onChange={event=>setQuery(event.target.value)}/><RelationshipsObjectList contacts={[contact]} query={query} emptyTitle='Empty' emptyDescription='' onOpen={()=>{}} onPatchColor={async()=>{}}/><button onClick={()=>setOpen(!open)}>Close review</button>{open?<ContactProposalFields packet={packet} onSaved={()=>{}} onEditingChange={()=>{}}/>:null}</>}
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale='${locale}' messages={messages}><App/></NextIntlClientProvider>);
`},plugins:[{name:"fixture",setup(b){b.onResolve({filter:/ManagerWorkspaceProvider$/},()=>({path:"workspace",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const useManagerWorkspace=()=>({workspace:{contacts:[]}});",loader:"js"}));}}],bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"}});
 await page.setViewportSize({width,height:950});await page.route("https://fixture.invalid/**",r=>r.fulfill({contentType:"text/html",body:`<style>${css}</style><div id='root' style='max-width:850px;padding:12px;margin:auto'></div>`}));await page.goto("https://fixture.invalid/");await page.addScriptTag({content:bundle.outputFiles[0].text});
 const names=page.locator(".om-relationship-card").first().locator(".om-contact-name");
 await expect(names.locator("span").first()).toHaveText(locale==="en"?"Language Fixture":"测试姓名");await expect(names.locator(".om-contact-name-alternates")).toContainText("検証用氏名");
 const search=page.getByRole("searchbox");await search.fill("検証用氏名");await expect(page.locator(".om-relationship-card")).toHaveCount(2);await search.fill("no such name");await expect(page.locator(".om-relationship-card")).toHaveCount(1);await search.fill("");
 await page.getByRole("button",{name:locale==="en"?"Edit":"编辑",exact:true}).click();const input=page.getByLabel(locale==="en"?"Japanese name":"日文姓名",{exact:true});await input.fill("Owner edited name");await page.getByRole("button",{name:locale==="en"?"Save changes":"保存修改",exact:true}).click();await expect(page.getByRole("alert")).toHaveText("CONTACT_STALE_REVIEW");await expect(input).toHaveValue("Owner edited name");
 await input.focus();await page.keyboard.press("Tab");await expect(input).not.toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath("names.png"),fullPage:true});await page.getByRole("button",{name:"Close review",exact:true}).click();await expect(input).toHaveCount(0);
});
