import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/chat-email-message.css", "utf8");
test.beforeAll(async () => {
 const result = await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
 import en from "./messages/en.json"; import zh from "./messages/zh-CN.json"; import {ChatSurface} from "./src/components/manager-desk/chat-surface";
 window.savedDraft=null;window.savedDrafts={};window.saveCalls=[];window.sentCalls=[];
 window.fetch=async(url,init)=>{const u=String(url);let payload={};let status=200;
  if(u==="/api/email/accounts")payload={enabled:true,primaryAccountId:"account",accounts:[{id:"account",email:"owner@example.com",status:"connected",enabled:true}]};
  else if(u==="/api/email/drafts"&&init?.method==="POST"){const b=JSON.parse(init.body);window.saveCalls.push({method:"POST",body:b});window.savedDraft={id:b.clientDraftId,accountId:b.accountId,draftKind:"new",state:"draft",provider:"gmail",toEmail:b.toEmails[0]||"",toEmails:b.toEmails,ccEmails:b.ccEmails,bccEmails:b.bccEmails,subject:b.subject,suggestedReply:b.body,composeSignature:b.composeSignature,updatedAt:"v1",attachments:[]};window.savedDrafts[window.savedDraft.id]=window.savedDraft;payload={draft:window.savedDraft};}
  else if(u.startsWith("/api/email/drafts/")){const id=u.split("/").pop();if(init?.method==="PATCH"){const b=JSON.parse(init.body);window.saveCalls.push({method:"PATCH",body:b});window.savedDraft={...window.savedDrafts[id],subject:b.subject,suggestedReply:b.suggestedReply,updatedAt:"v2"};window.savedDrafts[id]=window.savedDraft;}if(window.savedDrafts[id])payload={draft:window.savedDrafts[id]};else {status=404;payload={error:"Draft not found"};}}
  if(u.endsWith("/send"))window.sentCalls.push(u);
  return new Response(JSON.stringify(payload),{status,headers:{"Content-Type":"application/json"}});
 };
 const draft="Subject: Research assistant contract hours\\nTo: office@example.com\\n\\nDear Professor,\\n\\nCould we confirm my weekly hours before I return the signed form?\\n\\nBest regards,\\nWen";
 const body="Please confirm the contract details first.\\n\\n"+String.fromCharCode(96).repeat(3)+"email\\n"+draft+"\\n"+String.fromCharCode(96).repeat(3)+"\\n\\nKeep a copy of the signed form.";
 const japanese="石田先生\\n\\nご連絡が遅くなり申し訳ございません。本日中に送付いたします。(orBabylon)\\n\\nよろしくお願いいたします。\\n\\n林文";
 const locale=new URLSearchParams(location.search).get("locale")||"en";document.documentElement.lang=locale;window.actions=[];
 function App(){const [input,setInput]=React.useState("Keep my existing note");return <NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><ChatSurface ownerId="owner" assistantName="Mina" conversationTitle="RA contract hours" busy={false} input={input} onInput={setInput} messages={[{id:"one",role:"assistant",body},{id:"two",role:"assistant",body:String.fromCharCode(96).repeat(3)+"\\n"+japanese+"\\n"+String.fromCharCode(96).repeat(3)}]} onboardingChecklistCollapsed onboardingTodos={[]} onAsk={e=>{e.preventDefault();window.actions.push("send")}} onReplyMessage={m=>window.actions.push(m.id)} onChecklistCollapse={()=>{}} onChecklistItemClick={()=>{}} onChecklistReopen={()=>{}} onInlineMessageAction={()=>{}} showSetupGuideButtonGlow={false} status=""/></NextIntlClientProvider>};createRoot(document.getElementById("root")).render(<App/>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",plugins:[{name:"framework-link",setup(b){b.onResolve({filter:/^next\/link$/},()=>({path:"link",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'import React from "react";export default function Link({prefetch,children,...rest}){return React.createElement("a",rest,children)}',loader:"jsx",resolveDir:process.cwd()}));}}],loader:{".css":"empty",".module.css":"empty"},define:{"process.env.NODE_ENV":'"production"'}});
 script=result.outputFiles[0].text;
});
for(const width of [390,1280]) for(const theme of ["light","dark"]) for(const locale of ["en","zh-CN"]) test(`draft cards ${width}px ${theme} ${locale}`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
 await page.setViewportSize({width,height:900});
 await page.route("https://draft.test/**",route=>route.fulfill({contentType:"text/html",body:`<html data-theme="${theme}"><style>${css} .chat-surface{height:95vh;max-width:1000px;margin:auto} .chat-thread{min-height:0}</style><div id="root"></div></html>`}));
 await page.goto(`https://draft.test/?locale=${locale}`);await page.addScriptTag({content:script});
 const cards=page.locator(".chat-email-card");await expect(cards).toHaveCount(2);
 await expect(cards.nth(1).getByRole("status")).toContainText(locale==="en"?"needs review":"需要审核");
 const card=cards.first();await card.scrollIntoViewIfNeeded();await expect(card.locator("details")).not.toHaveAttribute("open");
 await card.locator("summary").focus();await page.keyboard.press("Enter");await expect(card.locator(".chat-email-text")).toBeVisible();
 await expect(card.locator(".chat-email-text")).toContainText("Could we confirm my weekly hours");
 await page.keyboard.press("Enter");await expect(card.locator("details")).not.toHaveAttribute("open");
 await card.getByRole("button",{name:locale==="en"?"Shorten":"精简",exact:true}).click();
 const input=page.locator(".composer input");await expect(input).toBeFocused();await expect(input).toHaveValue(/Keep my existing note[\s\S]*Subject: Research assistant contract hours/);
 expect(await page.evaluate(()=>(window as any).actions)).toEqual(["one"]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await card.getByRole("button",{name:locale==="en"?"Edit":"编辑",exact:true}).click();
 const editorBody=card.getByRole("textbox",{name:locale==="en"?"Email body":"邮件正文",exact:true});
 await expect(editorBody).toBeEnabled();await editorBody.fill("Edited confirmation.\n\n署名\n大学院");
 await card.getByRole("textbox",{name:locale==="en"?"Subject":"主题",exact:true}).fill("Edited meeting confirmation");
 await card.getByRole("button",{name:locale==="en"?"Save to Inbox drafts":"保存到收件箱草稿",exact:true}).click();
 await expect(card.getByRole("link",{name:locale==="en"?"Review in Inbox":"在收件箱中审核",exact:true})).toBeVisible();
 await expect(editorBody).toHaveValue("Edited confirmation.\n\n署名\n大学院");
 await editorBody.fill("Second edit.\n\n署名");await card.getByRole("button",{name:locale==="en"?"Save changes":"保存更改",exact:true}).click();
 await expect(card.getByRole("button",{name:locale==="en"?"Saved to Inbox drafts":"已保存到收件箱草稿",exact:true})).toBeDisabled();
 const receipt=await page.evaluate(()=>({calls:(window as any).saveCalls,sent:(window as any).sentCalls,draft:(window as any).savedDraft}));
 expect(receipt.calls).toHaveLength(2);expect(receipt.calls[0].method).toBe("POST");expect(receipt.calls[1].method).toBe("PATCH");expect(receipt.calls[1].body.expectedUpdatedAt).toBe("v1");expect(receipt.draft.state).toBe("draft");expect(receipt.sent).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 const uncertain=cards.nth(1);await uncertain.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("email-quality-warning.png"),fullPage:true});await uncertain.getByRole("button",{name:locale==="en"?"Edit":"编辑",exact:true}).click();
 const uncertainBody=uncertain.getByRole("textbox",{name:locale==="en"?"Email body":"邮件正文",exact:true});await expect(uncertainBody).toBeEnabled();await uncertainBody.fill("石田先生\n\nご確認をお願いいたします。\n\n林文");await expect(uncertain.getByRole("status")).toHaveCount(0);
 expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("email-cards.png"),fullPage:true});
});