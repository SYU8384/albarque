import {expect,test} from "@playwright/test";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
let script:string;
const css=readFileSync("src/app/globals.css","utf8")+readFileSync("src/components/manager-workspace/agent-task-panel.css","utf8");
test.beforeAll(async()=>{
 const result=await build({entryPoints:["tests/responsive/agent-tasks.fixture.tsx"],bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"}});
 script=result.outputFiles[0].text;
});
for(const width of [390,1280])for(const locale of ["en","zh-CN","ja"])for(const theme of ["light","dark"])test("task monitor "+width+" "+locale+" "+theme,async({page},info)=>{
 const copy=JSON.parse(readFileSync("messages/"+locale+".json","utf8")).agentTasks;
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.setViewportSize({width,height:900});
 await page.route("http://tasks.test/**",route=>route.fulfill({contentType:"text/html",body:'<html data-theme="'+theme+'"><body style="padding:12px;margin:0"><div id="root"></div></body></html>'}));
 await page.goto("http://tasks.test/?locale="+locale);await page.addStyleTag({content:css});await page.addScriptTag({content:script});
 await page.getByText(copy.heading,{exact:false}).click();await expect(page.getByText(copy.status.running,{exact:true})).toBeVisible();await expect(page.getByRole("textbox")).toHaveCount(0);
 await expect(page.getByRole("combobox")).toHaveCount(0);expect(await page.locator("#root").textContent()).not.toMatch(/opencode|native|runtime|configuration/i);
 const cancel=page.getByRole("button",{name:copy.cancel,exact:true});await expect(cancel).toBeEnabled();await cancel.click();await expect(cancel).toBeDisabled();await expect(page.getByText(copy.status.cancel_requested,{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await page.screenshot({path:info.outputPath("agent-tasks.png"),fullPage:true});expect(errors).toEqual([]);
});
