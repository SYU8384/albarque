import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";import en from "./messages/en.json";import {ApprovalInbox} from "./src/components/manager-workspace/ApprovalInbox";import {calendarSchemePreset} from "./src/lib/calendar-scheme";
const id="email-work-4c4b4ed9-b3d7-43a5-b706-b9a2aff32bf1-cal-transit-research-zoom-2026-10-14-1";
let packet={id:"p",title:"Transit-equity research group Zoom meeting (Hale)",summary:"Research meeting",reason:"Supported by the original email",status:"pending",updatedAt:"v1",mutations:[{id,kind:"create_calendar_item",calendarItem:{title:"Transit-equity research group Zoom meeting (Hale)",kind:"call",startsAt:"2026-10-14T12:00:00Z"}}],selectedMutationIds:[id],dependencies:[],proposalDependencies:[],conflicts:[],knowledgeSuggestions:[],canApproveSelected:true};
const item={kind:"proposal",id:"p",title:packet.title,reason:packet.reason,status:"pending",updated_at:"v1",created_at:"v1",queue_updated_at:null,item_type:"create_calendar_item",group_key:"calendar",priority:"normal",view:"suggested"};let attempts=0;
window.fetch=async(url,init)=>{let payload;const body=init?.body?JSON.parse(init.body):null;
if(String(url).includes("color-scheme/v2")){const scheme=calendarSchemePreset("simple");scheme.categories[0].name="Academic meetings";scheme.categories[0].colorId="3";payload={scheme};}
else if(String(url).includes("/api/approvals/proposal/"))payload={item,proposal:packet};
else if(String(url).includes("/api/proposals/p")&&body?.action==="update_item"){packet={...packet,mutations:packet.mutations.map(m=>({...m,calendarItem:{...m.calendarItem,title:body.title}}))};payload={proposal:packet};}
else if(String(url).includes("/api/proposals/p")&&body?.action==="approve_selected"){if(++attempts===1)return new Response(JSON.stringify({error:"Review changed. Reopen it before confirming."}),{status:409});packet={...packet,status:"approved",mutations:[]};payload={proposal:packet,calendarSync:[{status:new URLSearchParams(location.search).has("syncFailure")?"failed":"synced"}]};}
else if(String(url).includes("/api/workspace"))payload={workspace:{contacts:[],tasks:[],plans:[],calendarItems:[{id:"saved",title:packet.title}],notes:[],emailDrafts:[]}};
else payload={items:packet.status==="approved"?[]:[item],total:packet.status==="approved"?0:1,counts:{suggested:packet.status==="approved"?0:1,attention:0,suggestions:0,later:0,history:0},nextCursor:null};
return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en}><textarea aria-label="Preserved draft" defaultValue="Keep my draft"/><ApprovalInbox destination="work"/></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env": "{}", "process.env.NODE_ENV": '"production"',}, plugins: [{ name: "fixture", setup(b) {
 b.onResolve({ filter: /ManagerWorkspaceProvider/ }, () => ({ path: "provider", namespace: "fixture" }));
 b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
 b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: args.path === "provider" ? 'export const useManagerWorkspace=()=>({userId:"fixture",workspace:{contacts:[],calendarItems:[]},updateWorkspaceState:()=>{}});' : 'const params=new URLSearchParams(location.search);export const useSearchParams=()=>params;export const usePathname=()=>"/work";export const useRouter=()=>({push:()=>{},replace:()=>{}});', loader: "js" }));
 } }] }); script = result.outputFiles[0].text;
});
for (const width of [390, 1280]) for (const syncFailure of [false, true]) test(`calendar preview and approval ${width}px syncFailure=${syncFailure}`, async ({ page }, info) => {
 const errors: string[]=[]; page.on("pageerror", e=>errors.push(e.message));
 await page.setViewportSize({ width, height: 900 });
 await page.route("https://calendar-review.test/**", route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
 await page.goto("https://calendar-review.test/work"+(syncFailure?"?syncFailure=1":"")); await page.addScriptTag({content:script});
 await page.getByRole("button", {name:/Transit-equity research group Zoom meeting/}).last().click();
 const dialog=page.getByRole("dialog"); await expect(dialog).toBeVisible();
 const color=dialog.getByLabel("Calendar color");await expect(color).toContainText("Academic meetings · Grape");
 await expect(color.locator(".om-calendar-color-dot")).toHaveCSS("background-color","rgb(142, 36, 170)");
 await dialog.getByRole("button",{name:"Edit",exact:true}).click();
 await dialog.getByRole("textbox",{name:/proposal title/i}).fill("Dinner with friends");
 await expect(color).toContainText("Social · Basil");
 await dialog.getByRole("button",{name:"Save",exact:true}).click();
 await dialog.getByRole("button",{name:"Approve selected"}).click();
 await expect(dialog.getByRole("alert")).toContainText("Review changed");
 await expect(dialog.getByRole("checkbox").first()).toBeChecked();
 await page.screenshot({path:info.outputPath("calendar-review.png"),fullPage:true});
 await dialog.getByRole("button",{name:"Approve selected"}).click();await expect(dialog).not.toBeVisible();
 await expect(page.getByText(syncFailure?"Approved in Albarque; calendar sync needs attention.":"Approved.",{exact:true})).toBeVisible();
 await expect(page.getByRole("textbox",{name:"Preserved draft"})).toHaveValue("Keep my draft");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
});
