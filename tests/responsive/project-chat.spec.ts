import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string, css: string;
test.beforeAll(async () => {
  const fixture = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ProjectsSurface } from "./src/components/manager-workspace/ProjectsSurface";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale = new URL(location.href).searchParams.get("locale") || "en";
const id="10000000-0000-4000-8000-000000000001";
const project={id,title:"Independent project",summary:"An active collaboration",status:"active",updatedAt:"2026-11-05T03:00:00Z",milestones:[{id:"milestone",title:"Confirm next steps",status:"open",sortOrder:0}]};
let state={messages:[],run:null,updates:[],context:null};
window.fetch=async(url,options)=>{
 const path=String(url).split("?")[0];
 if(path.endsWith("/chat")&&options?.method==="POST"){
  const input=JSON.parse(options.body);
  state={...state,messages:[{id:"message",role:"user",body:input.message}],run:{id:"run",conversationId:"conversation",clientTurnId:input.requestId,status:"running",updatedAt:"2026-11-07T03:00:00Z",retryable:false}};
  window.completeProjectRun=()=>{project.milestones[0].status="done";project.updatedAt="2026-11-07T03:00:00Z";state={...state,run:{...state.run,status:"succeeded"},messages:[...state.messages,{id:"reply",role:"assistant",body:"Recorded your meeting and updated the milestone."}],updates:[{id:"update",runId:"run",message:input.message,createdAt:"2026-11-07T03:00:00Z",undoneAt:null,event:{title:"Meeting reported",summary:"Next steps confirmed.",occurredAt:"2026-11-06T03:00:00Z"},handoff:null,milestoneChanges:1}],context:{state:"no_open_step",status:"Next steps confirmed",nextStep:null,sourceId:"update"}}};
  return Response.json({run:state.run},{status:202});
 }
 if(path.endsWith("/chat"))return Response.json(state);
 if(path.endsWith("/correspondence"))return Response.json({correspondence:{emails:[{id:"mail",receivedAt:"2026-11-05T03:00:00Z",sender:"Collaborator",subject:"Review",summary:"Materials shared",direction:"incoming"}],files:[],milestones:[],handoff:null,unavailableCount:0}});
 return Response.json({project});
};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
` }, outfile: "project-chat-fixture.js", bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "navigation", setup(build) { build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" })); build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const useSearchParams=()=>new URLSearchParams(location.search);" })); } }] });
  script = fixture.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css = readFileSync("src/app/globals.css", "utf8") + fixture.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});
for (const width of [390,1280]) for (const theme of ["light","dark"]) {
  test(`floating chat and background updates at ${width}px ${theme}`, async ({page},testInfo)=>{
    const errors: string[]=[];page.on("pageerror",e=>errors.push(e.message));
    await page.setViewportSize({width,height:850});await page.clock.install();
    await page.route("https://project.fixture/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}body{margin:0}</style><div id="root"></div></html>`}));
    await page.goto("https://project.fixture/projects?project=10000000-0000-4000-8000-000000000001");await page.addScriptTag({content:script});
    const chat=page.getByRole("button",{name:/^Chat/});await chat.click();
    const dialog=page.getByRole("dialog",{name:"Mina"});await expect(dialog).toBeVisible();await expect(dialog).toHaveAttribute("aria-modal","false");
    await expect(page.getByRole("textbox",{name:"Message Mina"})).toBeEmpty();await expect(page.getByRole("button",{name:/Update progress on “Confirm next steps”/})).toBeVisible();
    const bounds=(await dialog.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);expect(bounds.y+bounds.height).toBeLessThanOrEqual(850);
    await page.screenshot({path:testInfo.outputPath("project-chat-open.png")});
    await page.getByRole("textbox").fill("We met yesterday and confirmed the next steps.");await page.getByRole("button",{name:"Send",exact:true}).click();
    // The taller mobile window covers the project heading; click the exposed outside margin.
    await expect(chat).toContainText("Working");await page.mouse.click(3,3);await expect(dialog).toHaveCount(0);
    await page.evaluate(()=>{(window as unknown as {completeProjectRun:()=>void}).completeProjectRun()});await page.clock.fastForward(12000);
    await expect(page.getByText("Meeting reported",{exact:true})).toBeVisible();await expect(page.getByLabel("New response")).toBeVisible();
    await page.getByRole("tab",{name:"Objectives",exact:true}).click();await expect(page.getByText("Completed",{exact:true})).toBeVisible();
    await chat.click();await expect(dialog).toContainText("Recorded your meeting and updated the milestone.");await expect(page.getByRole("textbox")).toBeEmpty();
    await page.getByRole("textbox").fill("Unsent draft");await page.keyboard.press("Escape");await expect(dialog).toHaveCount(0);await chat.click();await expect(page.getByRole("textbox")).toHaveValue("Unsent draft");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
    await page.screenshot({path:testInfo.outputPath("project-chat-complete.png")});
    await page.getByRole("button",{name:"View update",exact:true}).click(); await expect(dialog).toHaveCount(0); await expect(page.getByText("Meeting reported",{exact:true})).toBeVisible();
  });
}
