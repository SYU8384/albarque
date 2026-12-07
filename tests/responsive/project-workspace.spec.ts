import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string, css: string;
test.beforeAll(async () => {
 const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ProjectsSurface } from "./src/components/manager-workspace/ProjectsSurface";
import en from "./messages/en.json";
const id="10000000-0000-4000-8000-000000000001";
const project={id,title:"Transit Equity Papers with Prof. Hale",summary:"Research collaboration on transit equity, manuscript revisions and dataset checks.",status:"active",updatedAt:"2026-11-08T01:00:00Z",overview:{},context:{state:"needs_review",status:"Latest attachments received. Required changes need confirmation.",nextStep:"Review the latest reply.",sourceId:""},milestones:[{id:"10000000-0000-4000-8000-000000000002",title:"Confirm required manuscript revisions",status:"open",dueAt:"2026-11-12T00:00:00Z",sortOrder:0,updatedAt:"2026-11-08T01:00:00Z"},{id:"10000000-0000-4000-8000-000000000003",title:"Consolidate feedback",status:"done",completedAt:"2026-11-07T01:00:00Z",sortOrder:1,updatedAt:"2026-11-08T01:00:00Z"}]};
if(new URL(location.href).searchParams.has("empty")) project.milestones=[];
let activity=[], count=0;
window.fetch=async (url, options)=>{
 const path=String(url).split("?")[0];
 if(path.endsWith("/correspondence") && new URL(location.href).searchParams.has("loading")) await new Promise(resolve=>{window.finishHistory=resolve;});
 if(path.endsWith("/workspace")){
  const x=JSON.parse(options.body);
  if(x.action==="draft")return Response.json({draft:{description:"Drafted research purpose",context:{state:"waiting",status:"Awaiting feedback",nextStep:"Prof. Hale to review",sourceId:""},expectedUpdatedAt:project.updatedAt}});
  const revision=new Date(Date.parse("2026-11-08T02:00:00Z")+(++count)*1000).toISOString();
  if(x.action==="overview"){project.summary=x.description;project.context=x.context;project.overview={manualStatus:x.manualStatus};}
  else {let m=project.milestones.find(m=>m.id===x.id);if(x.action==="create"){m={id:crypto.randomUUID(),title:x.title,status:"open",dueAt:x.dueAt,details:x.details,sortOrder:3};project.milestones.push(m)};if(x.action==="done"){m.status="done";m.completedAt=revision};if(x.action==="reopen"){m.status="open";m.completedAt=undefined};if(x.action==="archive")m.archivedAt=revision;if(x.action==="restore")m.archivedAt=undefined;if(x.action==="delete")m.deletedAt=revision;m.updatedAt=revision;activity.unshift({id:crypto.randomUUID(),action:x.action,title:m.title,objectiveId:m.id,createdAt:revision});}
  project.updatedAt=revision;return Response.json({saved:true});
 }
 if(path.endsWith("/chat"))return Response.json({messages:[],run:null,updates:[],context:null});
 if(path.endsWith("/correspondence"))return Response.json({correspondence:{emails:[{id:"old",receivedAt:"2026-10-13T00:00:00Z",sender:"Prof. Hale",subject:"Initial materials",summary:"Earlier materials",direction:"incoming"},{id:"new",receivedAt:"2026-11-07T00:00:00Z",sender:"Prof. Hale",subject:"Latest attachments",summary:"Revised materials",direction:"incoming"}],files:[{id:"old-file",messageId:"old",filename:"Initial dataset.xlsx"},{id:"new-file",messageId:"new",filename:"Revised manuscript.docx"}],milestones:[],handoff:null,unavailableCount:0}});
 return Response.json({project,activity});
};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
` }, bundle: true, write: false, outfile: "project-workspace-fixture.js", platform: "browser", jsx: "automatic", define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "navigation", setup(build) { build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" })); build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const useSearchParams=()=>new URLSearchParams(location.search);" })); } }] });
 script=bundle.outputFiles.find(f=>f.path.endsWith(".js"))!.text; css=readFileSync("src/app/globals.css","utf8")+bundle.outputFiles.find(f=>f.path.endsWith(".css"))!.text;
});
for(const width of [390,1280]) for(const theme of ["light","dark"]) test(`project overview and objectives lifecycle ${width}px ${theme}`,async({page},testInfo)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:1050});
 await page.route("https://project.fixture/**",route=>route.fulfill({contentType:"text/html",body:'<html data-theme="'+theme+'"><style>'+css+'body{margin:0}</style><div id="root"></div></html>'}));
 await page.goto("https://project.fixture/projects?project=10000000-0000-4000-8000-000000000001");await page.addScriptTag({content:script});
 await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible();expect(await page.getByText("Latest attachments received. Required changes need confirmation.").count()).toBe(1);
 await page.getByRole("tab",{name:"Objectives",exact:true}).click();await expect(page.getByText("Completed Nov 7, 2026",{exact:true})).toBeVisible();
 await page.getByRole("region",{name:"Objectives",exact:true}).screenshot({path:testInfo.outputPath("objectives-refined.png")});
 await page.getByRole("checkbox",{name:"Mark Confirm required manuscript revisions done"}).click();await expect(page.getByRole("checkbox",{name:"Mark Confirm required manuscript revisions unfinished"})).toBeChecked();await expect(page.getByText("Completed Nov 8, 2026",{exact:true})).toBeVisible();
 await page.getByLabel("Actions for Confirm required manuscript revisions",{exact:true}).click();await page.getByRole("button",{name:"Archive",exact:true}).click();
 await page.getByRole("button",{name:"Archived 1",exact:true}).click();await expect(page.getByText("Completed Nov 8, 2026",{exact:true})).toBeVisible();await page.getByLabel("Actions for Confirm required manuscript revisions",{exact:true}).click();await page.getByRole("button",{name:"Restore",exact:true}).click();
 await page.getByRole("button",{name:"Current 2",exact:true}).click();await expect(page.getByRole("checkbox",{name:"Mark Confirm required manuscript revisions unfinished"})).toBeChecked();
 await page.getByRole("button",{name:"Add objective",exact:true}).click();await page.getByRole("textbox",{name:"Objective",exact:true}).fill("Prepare final tables");await page.getByLabel("Deadline (optional)").fill("2026-11-20");await page.getByRole("button",{name:"Save objective",exact:true}).click();await expect(page.getByLabel("Due Nov 20, 2026",{exact:true})).toBeVisible();
 await page.getByRole("tab",{name:"Timeline",exact:true}).click();await expect(page.getByText("Objective completed",{exact:true})).toBeVisible();await expect(page.getByText("Objective added",{exact:true})).toBeVisible();
 await page.getByRole("tab",{name:"Files 2"}).click();const files=page.locator('li').filter({has:page.getByRole("link",{name:/Save .* as/})});await expect(files.first()).toContainText("Revised manuscript.docx");
 await page.getByRole("tab",{name:/Objectives/}).click();
 await page.getByRole("button",{name:"Chat with Mina",exact:true}).click();
 await expect(page.getByRole("dialog",{name:"Mina",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"Add an objective",exact:true}).click();
 await expect(page.getByRole("textbox",{name:"Message Mina"})).toHaveAttribute("placeholder", "Add an objective: what do you want to achieve, and by when?");
 await page.getByRole("textbox",{name:"Message Mina"}).fill("An unsent objective request");
 await page.keyboard.press("Escape");
 await page.getByRole("button",{name:"Chat with Mina",exact:true}).click();
 await expect(page.getByRole("textbox",{name:"Message Mina"})).toHaveValue("An unsent objective request");
 await page.keyboard.press("Escape");
 await page.getByRole("button",{name:"Edit",exact:true}).click();
 const editor=page.getByRole("dialog",{name:"Edit overview",exact:true});
 const status=editor.getByRole("textbox",{name:"Current status",exact:true});
 await status.fill("The latest reply and revised attachments have arrived. Confirm the required manuscript changes, reconcile the dataset checks with Prof. Hale, and agree on the remaining revision scope before the next submission.");
 await expect(status).toBeFocused();
 expect(await status.evaluate(e=>e.scrollHeight<=e.clientHeight+2)).toBe(true);
 await page.screenshot({path:testInfo.outputPath("overview-editor.png"),fullPage:true,animations:"disabled"});await page.getByRole("textbox",{name:"About this project"}).fill("My project description");await page.getByRole("textbox",{name:"Current status",exact:true}).fill("");await page.getByRole("textbox",{name:"Current status",exact:true}).pressSequentially("My current status");await expect(page.getByRole("textbox",{name:"Current status",exact:true})).toHaveValue("My current status");await page.getByRole("button",{name:"Save overview",exact:true}).click();await expect(page.getByText("My project description",{exact:true})).toBeVisible();await expect(page.getByText("Status edited by you",{exact:true})).toBeVisible();
 await page.getByRole("button",{name:"Write overview with Mina",exact:true}).click();await expect(page.getByRole("textbox",{name:"About this project"})).toHaveValue("Drafted research purpose");await page.getByRole("button",{name:"Cancel",exact:true}).click();await expect(page.getByText("My project description",{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
});

for(const width of [390,1280]) for(const theme of ["light","dark"]) test(`refined objectives empty state ${width}px ${theme}`,async({page},testInfo)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:1050});
 await page.route("https://project.fixture/**",route=>route.fulfill({contentType:"text/html",body:'<html data-theme="'+theme+'"><style>'+css+'body{margin:0}</style><div id="root"></div></html>'}));
 await page.goto("https://project.fixture/projects?project=10000000-0000-4000-8000-000000000001&empty=1");await page.addScriptTag({content:script});
 await page.getByRole("tab",{name:"Objectives",exact:true}).click();
 const region=page.getByRole("region",{name:"Objectives",exact:true});
 await expect(region.getByRole("heading",{name:"Give this project a clear direction"})).toBeVisible();
 await expect(region.getByRole("button",{name:"Add objective",exact:true})).toHaveCount(1);
 await expect(region.getByRole("button",{name:/Mina/})).toHaveCount(0);
 await expect(page.getByRole("button",{name:"Chat with Mina",exact:true})).toHaveCount(1);
 const tabs=page.getByRole("tablist",{name:"Project views"});
 const navBounds=await tabs.boundingBox(), contentBounds=await region.boundingBox();
 expect(contentBounds!.y+20).toBeGreaterThan(navBounds!.y+navBounds!.height);
 await region.screenshot({path:testInfo.outputPath("objectives-empty.png")});
 await region.getByRole("button",{name:"Archived",exact:true}).click();await expect(region.getByRole("heading",{name:"No archived objectives",exact:true})).toBeVisible();
 await expect(region.getByRole("button",{name:"Add objective",exact:true})).toHaveCount(1);
 await region.getByRole("button",{name:"Current",exact:true}).click();await region.getByRole("button",{name:"Add objective",exact:true}).click();await expect(page.getByRole("dialog",{name:"Add objective",exact:true})).toBeVisible();
 await page.getByRole("button",{name:"Cancel",exact:true}).click();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
});

for (const width of [390, 1280]) for (const theme of ["light", "dark"]) test(`project history loading ${width}px ${theme}`, async ({ page }, testInfo) => {
 await page.setViewportSize({ width, height: 1050 });
 await page.route("https://project.fixture/**", route => route.fulfill({ contentType: "text/html", body: '<html data-theme="'+theme+'"><style>'+css+'body{margin:0}</style><div id="root"></div></html>' }));
 await page.goto("https://project.fixture/projects?project=10000000-0000-4000-8000-000000000001&loading=1");
 await page.addScriptTag({ content: script });
 await expect(page.getByRole("heading", { name: "Transit Equity Papers with Prof. Hale" })).toBeVisible();
 await expect(page.getByRole("status", { name: "Loading projects" })).toBeVisible();
 await expect(page.getByText("No status recorded yet.")).toHaveCount(0);
 await expect(page.getByRole("tab", { name: "Files 0", exact: true })).toHaveCount(0);
 await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
 await page.screenshot({ path: testInfo.outputPath("project-loading.png"), fullPage: true });
 await page.evaluate(() => (window as unknown as { finishHistory: () => void }).finishHistory());
 await expect(page.getByRole("tab", { name: "Files 2", exact: true })).toBeVisible();
 await expect(page.getByRole("status", { name: "Loading projects" })).toHaveCount(0);
});
