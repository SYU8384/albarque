import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script = "";
const css = ["src/app/globals.css", "src/components/manager-workspace/updates-highlight.css", "src/components/manager-workspace/message-reply-menu.css"].map(p => readFileSync(p,"utf8")).join("\n");
test.beforeAll(async () => {
 const bundle = await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
 import {UpdatesHighlight} from "./src/components/manager-workspace/UpdatesHighlight";import {UpdatesMessageActions} from "./src/components/manager-workspace/UpdatesMessageActions";
 import {UpdatesSecurityDigest} from "./src/components/manager-workspace/UpdatesSecurityDigest";import {groupUpdatesSecurity} from "./src/lib/updates-security";
 import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
 const locale=new URLSearchParams(location.search).get("locale")||"en";const cn=locale!=="en";
 const examples=cn?[
 ["何教授发回了论文和核对清单。需要核实的两点是：7,747 与 5,724 个月是否涵盖不同任职角色，以及组织和政策类别的 1,433 与部门类别的 1,249 为什么不同。这些是定义和范围问题，尚不能认定为数据错误。","建议先对照源数据核实这两点，再润色文字。","教授的邮件"],
 ["ICC 茶会的入场邮件列明：17:15 开始签到，地点为 25 号楼一层 Garden Hall。","如果你打算参加，请携带学生证，并出示入场邮件。","茶会入场邮件"],
 ["More Contact 今天通报：9 月的一次可疑登录查看了你的姓名、地址、电话和邮箱，以及发票和购买记录。通知没有报告支付卡信息泄露或财务损失。","如果你还没有修改密码，请通过该服务的登录页面设置独立密码。","安全通知"]
 ]:[
 ["Prof. Hale returned the manuscript and checklist. The two checks concern whether 7,747 versus 5,724 months cover different roles, and why the organizational/policy count is 1,433 versus 1,249 for departments. These are questions about definitions and scope, not confirmed data errors.","Check those two against the source data before polishing the wording.","His email"],
 ["The ICC Tea Party entry email lists 17:15 check-in at Garden Hall, Building 25, first floor.","If you are going, bring your student ID and show the entry email.","Event entry email"],
 ["More Contact reports that a suspicious login accessed your personal and purchase information in September. The notice does not report payment-card exposure or financial loss.","If you have not already changed the password, use the service's login page to set a unique one.","Their notice"]];
 window.fixtureCalls=[];window.fetch=async(url)=>{window.fixtureCalls.push(String(url));const id=String(url).split("/").pop();return new Response(JSON.stringify({message:{id,subject:"Source "+id,sender:"Office",receivedAt:"2026-10-20T06:00:00Z",bodyText:"Exact source "+id,attachments:[]}}),{headers:{"Content-Type":"application/json"}})};
 const digestMode=new URLSearchParams(location.search).has("digest");
 if(digestMode)examples.push(cn?["Cloudflare 要求更新 Tunnel 的 cloudflared。当前安装版本尚未确认。","请核对版本；Docker/Kubernetes 需要更新镜像并重新部署。","Cloudflare 通知"]:["Cloudflare requires a Tunnel security update. Your installed version is not confirmed.","Check the version; Docker/Kubernetes requires a new image and redeployment.","Cloudflare notice"]);
 function App(){const [dismissed,setDismissed]=useState([]);const [input,setInput]=useState("Unfinished question");const [target,setTarget]=useState("");
 const messages=examples.map(([summary,nextStep,label],i)=>({id:"h"+i,role:"assistant",createdAt:"2026-10-20T0"+(i+1)+":00:00Z",body:summary+"\\n\\n"+nextStep,proactive:{eventId:"e"+i,sourceMessageId:"mail"+i,sender:"Office",receivedAt:"2026-10-20",highlight:{topic:digestMode&&i>=2?"security":undefined,kind:"attention",summary,nextStep,significance:cn?"请查看原始邮件以核实完整背景。":"Check the original email for the full context.",replyAppropriate:false,evidence:[{messageId:"mail"+i,quote:"Exact source mail"+i}],sourceReferences:[{messageId:"mail"+i,label}]}}}));
 const renderItem=message=>{const i=Number(message.id.slice(1));return <UpdatesHighlight key={message.id} message={message} busy={false} dismissed={dismissed.includes(i)} onAction={async()=>setDismissed([...dismissed,i])} onReply={()=>{setTarget(message.id);document.querySelector("textarea").focus()}} onDraft={()=>{}} showDraftButton={false} actions={<UpdatesMessageActions message={message} dismissed={dismissed.includes(i)}/>}/>};
 return <main style={{maxWidth:760,margin:"0 auto",padding:16,height:"90vh",overflowY:"auto"}}>{groupUpdatesSecurity(messages).map(group=>group.length>1?<UpdatesSecurityDigest key={group[0].id} messages={group} renderItem={renderItem}/>:renderItem(group[0]))}<label>Question<textarea value={input} onChange={e=>setInput(e.target.value)}/></label><output>{target}</output><div style={{height:400}}/></main>}

 createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={cn?zh:en}><App/></NextIntlClientProvider>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty",".module.css":"empty"},define:{"process.env.NODE_ENV":'"production"',},plugins:[{name:"fixture",setup(b){
 b.onResolve({filter:/UpdatesContextActions$/},()=>({path:"context",namespace:"fixture"}));
 b.onResolve({filter:/^next\/navigation$/},()=>({path:"navigation",namespace:"fixture"}));
 b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="context"?"export const UpdatesContextActions=()=>null":args.path==="navigation"?'export const usePathname=()=>"/en/manager";export const useRouter=()=>({replace:()=>{}});export const useSearchParams=()=>new URLSearchParams();':'import React from "react";export default function Link({href,children,...rest}){return React.createElement("a",{href,...rest},children)}',loader:"jsx",resolveDir:process.cwd()}));
 }}]});script=bundle.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"])for(const theme of ["light","dark"])for(const width of [390,1280])test(`quiet timeline ${locale} ${theme} ${width}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 const t=JSON.parse(readFileSync(`messages/${locale}.json`,"utf8")).managerConversation.updates;
 const labels={menu:t.messageActions,ask:t.askAboutThis,details:t.details,dismiss:t.notImportant,muted:t.muteSender,close:t.closeEmail,source:locale==="en"?"Event entry email":"茶会入场邮件"};
 await page.setViewportSize({width,height:900});await page.route("https://timeline.test/**",r=>r.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>`}));await page.goto(`https://timeline.test/?locale=${locale}`);await page.addScriptTag({content:script});
 const messages=page.locator(".updates-highlight");await expect(messages).toHaveCount(3);
 await expect(messages.first().locator(".updates-highlight-header .manager-message-markdown")).toHaveCSS("font-weight","400");
 await expect(messages.first().locator(".updates-highlight-meta")).not.toContainText("Office");
 expect(await messages.first().locator(".updates-highlight-content time").count()).toBe(0);
 await expect(page.locator(".updates-evidence").first()).not.toBeVisible();
 const source=messages.nth(1).getByRole("button",{name:labels.source});await source.click();await expect(page.getByRole("dialog")).toBeVisible();await expect(page.getByRole("dialog").getByText("Exact source mail1",{exact:true})).toBeVisible();
 await page.keyboard.press("Escape");await expect(source).toBeFocused();await expect(page.getByRole("dialog")).toHaveCount(0);
 const trigger=messages.first().getByRole("button",{name:labels.menu});await trigger.click();await expect(page.getByRole("menuitem",{name:labels.ask})).toBeFocused();
 await page.keyboard.press("ArrowDown");await expect(page.getByRole("menuitem",{name:labels.details,exact:true})).toBeFocused();await page.keyboard.press("Enter");await expect(messages.first().getByRole("region",{name:labels.details})).toBeFocused();
 await trigger.click();await page.getByRole("menuitem",{name:labels.details,exact:true}).click();await expect(messages.first().locator(".updates-evidence")).not.toBeVisible();
 await trigger.click();await page.keyboard.press("End");await expect(page.getByRole("menuitem",{name:labels.muted})).toBeFocused();
 const bounds=await page.getByRole("menu").boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(8);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width-8);
 await page.keyboard.press("Home");await page.keyboard.press("Enter");await expect(page.getByRole("textbox")).toBeFocused();await expect(page.getByRole("textbox")).toHaveValue("Unfinished question");await expect(page.locator("output")).toHaveText("h0");
 await trigger.click();await page.locator("main").evaluate(el=>el.scrollBy(0,200));await expect(page.getByRole("menu")).toHaveCount(0);
 await page.locator("main").evaluate(el=>el.scrollTo(0,0));
 await page.screenshot({path:info.outputPath("timeline.png"),fullPage:true});
 await trigger.click();await page.getByRole("menuitem",{name:labels.dismiss}).click();await trigger.click();await expect(page.getByRole("menuitem",{name:labels.dismiss})).toHaveCount(0);await page.keyboard.press("Escape");await expect(trigger).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
 expect(await page.evaluate(()=>(window as any).fixtureCalls)).toEqual(["/api/email/messages/mail1"]);
});

test.describe("touch interaction",()=>{
 test.use({hasTouch:true,viewport:{width:390,height:844}});
 test("opens source and evidence through touch targets",async({page})=>{
  await page.route("https://timeline-touch.test/**",r=>r.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));
  await page.goto("https://timeline-touch.test/");await page.addScriptTag({content:script});
  const first=page.locator(".updates-highlight").first();const source=first.getByRole("button",{name:"His email"});
  expect((await source.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await source.tap();await expect(page.getByRole("dialog")).toBeVisible();await page.getByRole("button",{name:"Close email",exact:true}).tap();await expect(source).toBeFocused();
  const menu=first.getByRole("button",{name:"Message actions"});await menu.tap();
  const details=page.getByRole("menuitem",{name:"Details",exact:true});expect((await details.boundingBox())!.height).toBeGreaterThanOrEqual(44);await details.tap();
  await expect(first.getByRole("region",{name:"Details"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 });
});

for(const locale of ["en","zh-CN"])for(const theme of ["light","dark"])for(const width of [320,390,1280])test(`security digest ${locale} ${theme} ${width}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:900});
 await page.route("https://security.test/**",r=>r.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css}</style><div id="root"></div></html>`}));
 await page.goto(`https://security.test/?locale=${locale}&digest=1`);await page.addScriptTag({content:script});
 const digest=page.locator(".updates-security-digest");await expect(digest).toHaveCount(1);
 await expect(digest.locator("li")).toHaveCount(2);
 await expect(digest.locator("time:visible")).toHaveCount(1);
 const links=digest.locator(".updates-source-link");await expect(links).toHaveCount(2);
 await links.nth(1).click();await expect(page.getByRole("dialog")).toContainText("Source mail3");
 await page.getByRole("button",{name:locale==="en"?"Close email":"关闭邮件",exact:true}).click();await expect(links.nth(1)).toBeFocused();
 const menu=digest.getByRole("button",{name:locale==="en"?"Message actions":"消息操作"}).nth(1);await menu.click();
 await page.getByRole("menuitem",{name:locale==="en"?"Ask about this":"询问这条提醒"}).click();await expect(page.locator("output")).toHaveText("h3");
 await expect(page.getByRole("textbox")).toHaveValue("Unfinished question");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);
 await digest.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("security-digest.png"),fullPage:true});
});
