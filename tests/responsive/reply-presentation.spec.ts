import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
declare global { interface Window { calls: Array<{url:string;method?:string}>; applied?: boolean; } }
let script:string;
const css=readFileSync("src/app/globals.css","utf8");
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {EmailSettingsSurface} from "./src/app/[locale]/(app)/settings/email/EmailSettingsSurface";
import {ReplyPresentationEditor} from "./src/components/manager-workspace/inbox/reply-presentation-editor";
import {initialWorkspace} from "./src/lib/sample-workspace";import en from "./messages/en.json";
window.calls=[];window.settingsSaves=[];
const preferences={closingPhrase:"Best,",signatureName:"Wen",tone:"professional",fontFamily:"system",fontSizePx:14,languageOverrides:{ja:{closingPhrase:"よろしくお願いいたします。",signatureName:"林文"}}};
window.fixtureManager={workspace:{...initialWorkspace,emailDraftingPreferences:preferences},patchWorkspaceSettings:async(input)=>{window.settingsSaves.push(input);window.fixtureManager.workspace={...window.fixtureManager.workspace,...input};},refreshEmailState:async()=>{}};
const draft={id:"draft-1",provider:"gmail",toEmail:"hale@example.com",fromEmail:"hale@example.com",subject:"Research",suggestedReply:"Ruohale様\\n\\n何先生\\n\\nご指摘ありがとうございます。\\n\\nBest,\\nWen",replyLanguage:"ja",state:"draft",updatedAt:"v1"};
window.fetch=async(input,init)=>{window.calls.push({url:String(input),method:init?.method});if(String(input).includes("/api/email/drafts/draft-1")){const changes=JSON.parse(init.body);return new Response(JSON.stringify({ok:true,draft:{...draft,...changes,updatedAt:"v2"}}),{headers:{"Content-Type":"application/json"}});}return new Response(JSON.stringify({settings:{enabled:true,style_enabled:true,policy_accepted_at:"2026-10-13"},profiles:[],observations:[],activities:[],evidence:[],observationCount:0}),{headers:{"Content-Type":"application/json"}});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en}><main style={{maxWidth:900,margin:"auto",padding:16}}><EmailSettingsSurface section="drafting"/><ReplyPresentationEditor draft={draft} onSaved={()=>{window.applied=true;}}/></main></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty", ".module.css": "empty"},define:{"process.env.NODE_ENV":'"production"',},plugins:[{name:"fixture-providers",setup(b){b.onResolve({filter:/ManagerWorkspaceProvider/},()=>({path:"provider",namespace:"fixture"}));b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="provider"?'export const useManagerWorkspace=()=>window.fixtureManager;':args.path==="navigation"?'export const usePathname=()=>"/en/settings/email/drafting";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();': 'import React from "react";export default function Link(props){return React.createElement("a",props,props.children);}',loader:"jsx",resolveDir:process.cwd()}));}}]});script=result.outputFiles[0].text;
});
for(const width of [390,1280]) test(`language profile and explicit repair at ${width}px`,async({page},info)=>{
 page.on("pageerror",error=>console.log("Fixture browser error:",error.message));
 await page.setViewportSize({width,height:1000});await page.setContent(`<style>${css}</style><div id="root"></div>`);await page.addScriptTag({content:script});
 await page.getByLabel("Signature profile").selectOption("ja",{timeout:5000});await expect(page.getByLabel("Signature name",{exact:true}).first()).toHaveValue("林文");
 await expect(page.locator(".om-email-signature-preview")).toContainText("よろしくお願いいたします。");
 await page.getByRole("button",{name:"Save preferences"}).click();
 await page.getByLabel("Signature profile").selectOption("default");
 await expect(page.getByLabel("Signature name",{exact:true}).first()).toHaveValue("Wen");
 await page.getByLabel("Signature profile").selectOption("ja");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("language-profile.png"),fullPage:true});
 await page.getByText("Greeting & signature",{exact:true}).click();await page.getByRole("button",{name:"Fix greeting & signature",exact:true}).click();
 const preview=page.getByRole("region",{name:"Proposed greeting and signature correction"});await expect(preview).toContainText("何先生");await expect(preview).not.toContainText("Ruohale様");await expect(preview).toContainText("林文");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await preview.scrollIntoViewIfNeeded();
 await page.screenshot({path:info.outputPath("repair-preview.png"),fullPage:false});
 expect(await page.evaluate(()=>window.calls.some(c=>c.url.includes("/draft")||c.url.includes("reply-suggestion")))).toBe(false);
 await page.getByRole("button",{name:"Apply to this draft"}).click();await expect.poll(()=>page.evaluate(()=>Boolean(window.applied))).toBe(true);
 expect(await page.evaluate(()=>window.calls.filter(c=>c.method==="PATCH").length)).toBe(1);
});
