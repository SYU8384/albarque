import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
 const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
import {MailNavigation} from "./src/components/manager-workspace/inbox/mail-navigation";import {ConversationStatus} from "./src/components/email/ConversationStatus";import {SentConversationStatus} from "./src/components/email/SentConversationStatus";
const locale=new URLSearchParams(location.search).get("locale")||"en";
function Fixture(){const [queue,setQueue]=useState("waiting");const triage={queue,disposition:"inbox",priority:"medium",reason:"Automatic conversation: waiting — Alice owes the signed contract.",nextCheckAt:"2026-12-03T09:00:00Z",flags:[],labels:[],suggestedLabels:[],dismissedLabels:[],userLockedFields:[],version:1};return <NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><MailNavigation view="inbox" workflows={queue==="waiting"?["waiting"]:queue==="fyi"?["fyi"]:queue==="to_do"?["suggestions"]:["important"]} counts={{suggestions:1,important:0,waiting:1,fyi:1,done:0,spam:0,trash:0}} onView={()=>{}} onSection={s=>setQueue(s[0]==="suggestions"?"to_do":s[0]==="important"?"review":s[0])}/><article style={{padding:16,maxWidth:680}}><h2>Contract signature</h2><ConversationStatus message={{triage}}/></article><section aria-label="Sent conversation"><SentConversationStatus draftId="confirmed-sent"/></section></NextIntlClientProvider>}
createRoot(document.getElementById("root")).render(<Fixture/>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
 script = bundle.outputFiles[0].text;
});
for (const locale of ["en", "zh-CN"]) for (const width of [390, 1280]) test(`one automatic conversation status: ${locale} ${width}px`, async ({ page }, testInfo) => {
 const zh = locale === "zh-CN"; const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
 await page.setViewportSize({ width, height: 900 });
 await page.route("**/api/email/conversations/sent/confirmed-sent", route => route.fulfill({ json: { triage: { queue:"waiting",disposition:"inbox",reason:"The confirmed request is awaiting a reply.",nextCheckAt:"2026-12-03T09:00:00Z" } } }));
 await page.route(/^https:\/\/conversation\.fixture\/(?:\?.*)?$/, route => route.fulfill({ contentType: "text/html", body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}body{margin:12px}*{box-sizing:border-box}</style><main id="root"></main>` }));
 await page.goto(`https://conversation.fixture/?locale=${locale}`); await page.addScriptTag({ content: script });
 const article = page.locator("article");
 await expect(article.getByText("FYI", { exact:true })).toBeVisible();
 await expect(article.getByText(/Alice owes/)).toHaveCount(0);
 await expect(article.getByText(zh ? /下次查看/ : /Next check/)).toHaveCount(0);
 await expect(page.getByRole("region", {name:"Sent conversation"}).getByText("FYI",{exact:true})).toBeVisible();
 await expect(page.getByRole("textbox")).toHaveCount(0); await expect(page.getByRole("button", {name:/Follow|跟进计划|设置跟进/})).toHaveCount(0);
 await page.getByRole("button", {name:zh?/需要处理/:/Needs action/}).click();
 await expect(article.getByText(zh?"需要行动":"Needs action",{exact:true})).toBeVisible();await expect(article.getByText(zh?/下次查看/:/Next check/)).toHaveCount(0);
 await page.getByRole("button", {name:zh?/待审阅/:/For review/}).click();
 await expect(article.getByText(zh?"待查看":"For review",{exact:true})).toBeVisible();await expect(article.getByText(zh?/下次查看/:/Next check/)).toHaveCount(0);
 await page.getByRole("button", {name:zh?/动态/:/Updates/}).click(); await expect(article.getByText("FYI",{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true); expect(errors).toEqual([]);
 await page.screenshot({path:testInfo.outputPath(`status-${locale}-${width}.png`),fullPage:true});
});
