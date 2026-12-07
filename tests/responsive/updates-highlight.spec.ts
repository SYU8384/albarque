import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import fs from "node:fs";
let script = "";
const menuCss = fs.readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + fs.readFileSync("src/app/globals.css", "utf8") + fs.readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
 import React, {useState} from "react"; import {createRoot} from "react-dom/client"; import {NextIntlClientProvider} from "next-intl";
 import {UpdatesHighlight} from "./src/components/manager-workspace/UpdatesHighlight"; import en from "./messages/en.json"; import zh from "./messages/zh-CN.json";
 const locale=new URLSearchParams(location.search).get("locale")||"en";
 const message={id:"h",role:"assistant",body:"Hollin workshop today.",proactive:{eventId:"e",sourceMessageId:"mail",sender:"Office",receivedAt:"2026-10-14",highlight:{kind:"opportunity",summary:locale==="en"?"Hollin has a workshop today for graduate students interested in discussing research methods, meeting colleagues, and learning about upcoming opportunities at the university.":"早稻田今天为研究生举办研讨会，内容包括研究方法讨论、认识其他研究者，以及了解学校近期的学术活动和参与机会。欢迎有兴趣的同学查看完整活动安排并决定是否参加。",significance:"Open to graduate students at your university.",nextStep:locale==="en"?"In case you would like to join, check the program.":"如果你想参加，可以查看活动安排。",postSendReview:true,attachmentEvidence:[{messageId:"mail",attachmentId:"file",filename:"TA form.pdf",sha256:"hash",location:"Page 1, Application date",quote:"April 14, 2026"}],replyAppropriate:true,evidence:[{messageId:"mail",quote:"Graduate students are welcome."}]}}};
 function App(){const [target,setTarget]=useState(false);const [input,setInput]=useState("Unfinished question");return <main style={{maxWidth:650,margin:"auto",padding:16}}><UpdatesHighlight message={message} busy={false} actions={<a href="/inbox?message=mail">View email</a>} onReply={()=>{setTarget(true);document.querySelector("input").focus()}} onDraft={()=>{window.draftTarget="mail"}}/>{target?<div className="updates-reply-preview">Replying to Hollin workshop<button onClick={()=>setTarget(false)}>Cancel reply</button></div>:null}<input aria-label="Question" value={input} onChange={e=>setInput(e.target.value)}/></main>}
 createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><App/></NextIntlClientProvider>);
 ` }, bundle: true, write: false, platform: "browser", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env.NODE_ENV": '"production"',} }); script=result.outputFiles[0].text;
});
for(const locale of ["en","zh-CN"]) for(const width of [390,1280]) test(`folded Updates reply at ${width}px in ${locale}`, async ({page},info) => {
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));await page.setViewportSize({width,height:900});await page.route("https://fixture.local/**",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));await page.goto(`https://fixture.local/?locale=${locale}`);await page.addScriptTag({content:script});
 const card=page.locator(".updates-highlight");
 const header=card.locator(".updates-highlight-header");
 await expect(header.locator(".manager-message-markdown")).toBeVisible();
 await expect(header.locator("span")).toHaveCount(0);
 const summaryBounds=await header.locator(".manager-message-markdown").boundingBox();
 const menuButton=header.getByRole("button",{name:locale==="en"?"Message actions":"消息操作"});
 const menuBounds=await menuButton.boundingBox();
 expect(summaryBounds!.height).toBeGreaterThan(36);
 expect(Math.abs(summaryBounds!.y-menuBounds!.y)).toBeLessThanOrEqual(1);
 expect(summaryBounds!.x+summaryBounds!.width).toBeLessThanOrEqual(menuBounds!.x);
 expect(menuBounds!.x+menuBounds!.width).toBeLessThanOrEqual(width);
 await menuButton.focus();await page.keyboard.press("Enter");
 await expect(page.getByRole("menuitem",{name:locale==="en"?"Ask about this":"询问这条提醒"})).toBeFocused();
 await page.keyboard.press("Escape");await expect(menuButton).toBeFocused();
 await expect(page.locator(".updates-evidence")).not.toBeVisible();await expect(page.getByText("Graduate students are welcome.")).not.toBeVisible();await menuButton.click();await page.getByRole("menuitem",{name:locale==="en"?"Details":"详情",exact:true}).click();await expect(page.getByText("Graduate students are welcome.")).toBeVisible();await expect(page.getByRole("link",{name:"TA form.pdf"})).toHaveAttribute("href","/api/email/messages/mail/attachments/file?inline=1");await expect(page.getByText("April 14, 2026")).toBeVisible();await menuButton.click();await page.getByRole("menuitem",{name:locale==="en"?"Details":"详情",exact:true}).click();
 await page.locator(".updates-highlight").click({button:"right"});await page.getByRole("menuitem",{name:locale==="en"?"Ask about this":"询问这条提醒"}).click();await expect(page.getByRole("textbox")).toBeFocused();await expect(page.getByRole("textbox")).toHaveValue("Unfinished question");await page.getByRole("button",{name:"Cancel reply"}).click();await expect(page.locator(".updates-reply-preview")).toHaveCount(0);
 await page.getByRole("button",{name:locale==="en"?"Message actions":"消息操作"}).click();await page.keyboard.press("Escape");await expect(page.getByRole("menu")).toHaveCount(0);await page.getByRole("button",{name:locale==="en"?"Make draft":"生成草稿"}).click();expect(await page.evaluate(()=>(window as any).draftTarget)).toBe("mail");expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);expect(errors).toEqual([]);await page.screenshot({path:info.outputPath("updates.png"),fullPage:true});
});
