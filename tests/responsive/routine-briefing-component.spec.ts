import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const menuCss = readFileSync("src/components/manager-workspace/message-reply-menu.css", "utf8");
const css = menuCss + readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
import {ChatSurface} from "./src/components/manager-desk/chat-surface";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
const locale=window.fixtureLocale;
const report=(id,generatedAt)=>({id,role:"assistant",body:id,briefing:{routineRunId:id,reportId:id,report:{title:"Hollin inbox briefing "+id,generatedAt,windowLabel:"Since last briefing",overview:"Research replies and upcoming events.",groups:[{id:"p",label:"Priorities",priority:"high",summary:"",items:[],topics:Array.from({length:8},(_,i)=>({id:"t"+i,title:i===0?"QCA conference reply due":"Hollin research event "+i,summary:i===0?"Review the schedule and confirm attendance. ".repeat(20):"The Hollin research forum opens next month. Review the programme and registration details.",sourceMessageIds:["source-1"],sources:[{messageId:"source-1",subject:"Hollin event invitation"}]}))}]}}});
const now=new Date();const earlier=new Date(now.getTime()-86400000);
const noop=()=>{};
function Fixture(){const [messages,setMessages]=useState([report("older",earlier.toISOString()),report("latest",now.toISOString())]);const[input,setInput]=useState("");return <div className="manager-conversation-main" style={{height:"100vh",width:"100%"}}><ChatSurface assistantName="Mina" conversationTitle="Email briefing" busy={false} routineBriefing={{id:"r",timeZone:"Asia/Tokyo"}} messages={messages} input={input} onInput={setInput} onAsk={e=>e.preventDefault()} onboardingChecklistCollapsed={true} onboardingTodos={[]} showSetupGuideButtonGlow={false} status="" onChecklistCollapse={noop} onChecklistReopen={noop} onChecklistItemClick={noop} onInlineMessageAction={noop} composerAccessory={<div className="manager-routine-composer-bar"><div className="manager-routine-meta"><span>Active</span><span>Next Oct 18, 2026, 8:30 AM</span></div><div className="manager-routine-actions"><button>Edit routine</button><button>Pause</button><button onClick={()=>setMessages(m=>[...m,report("fresh",new Date(now.getTime()+1000).toISOString())])}>Run now</button></div></div>} /></div>}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><Fixture/></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env": "{}", "process.env.NODE_ENV": '"production"',} });
  script = result.outputFiles[0].text;
});

for (const width of [390, 1280]) for (const locale of ["en", "zh-CN"]) test(`dated routine ${locale} at ${width}px`, async ({ page }, info) => {
  page.on("pageerror", error => { throw error; });
  await page.setViewportSize({ width, height: 900 });
  await page.setContent(`<style>${css}body{margin:0}#root{height:100vh}</style><div id="root"></div>`);
  await page.evaluate(value => { (window as unknown as { fixtureLocale: string }).fixtureLocale = value; }, locale);
  await page.addScriptTag({ content: script });
  const latest = page.locator("[data-latest-briefing]");
  await expect(latest.getByRole("heading", { name: "Hollin inbox briefing latest" })).toBeVisible();
  await expect(latest.locator(".manager-briefing-run-date time")).toContainText(locale === "en" ? "Today" : "今天");
  await expect(latest.locator(".manager-briefing-run-date time")).toBeInViewport();
  expect(await latest.locator(".manager-briefing-report").evaluate(el => getComputedStyle(el).fontSize)).toBe("14px");
  expect(await latest.locator(".manager-briefing-report > header > h2").evaluate(el => getComputedStyle(el).fontSize)).toBe("20px");
  expect(await latest.locator(".manager-briefing-group > h3").first().evaluate(el => getComputedStyle(el).fontSize)).toBe("18px");
  expect(await latest.locator("h4").first().evaluate(el => getComputedStyle(el).fontSize)).toBe("15px");
  expect(await latest.locator(".manager-message-markdown").first().evaluate(el => getComputedStyle(el).lineHeight)).toBe("20.3px");
  const details = latest.locator(".manager-briefing-topic .manager-briefing-details").first();
  await details.getByRole("button", {name:locale === "en" ? "Show details" : "显示详情"}).focus(); await page.keyboard.press("Enter");
  await expect(details.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  await expect(latest.getByRole("link", { name: /Hollin event invitation/ }).first()).toHaveAttribute("href", `/${locale}/inbox?message=source-1`);
  // Measure expansion after native focus scrolling settles immediately, rather than
  // sampling the chat thread's in-flight CSS smooth-scroll animation.
  await page.addStyleTag({ content: ".chat-thread { scroll-behavior: auto !important; }" });
  const history = page.locator(".manager-briefing-history");
  await expect(history).not.toHaveAttribute("open", "");
  await history.locator(":scope > summary").focus(); await page.keyboard.press("Enter");
  const older = history.locator(".manager-briefing-history-run").first();
  await older.locator(":scope > summary").focus();
  const before = await page.locator(".chat-thread").evaluate(el => el.scrollTop);
  await page.keyboard.press("Enter");
  await expect(older.getByRole("heading", { name: "Hollin inbox briefing older" })).toBeVisible();
  expect(await page.locator(".chat-thread").evaluate(el => el.scrollTop)).toBe(before);
  expect(await older.locator(".manager-briefing-group > h3").first().evaluate(el => getComputedStyle(el).fontSize)).toBe("18px");
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(latest).toHaveAttribute("data-latest-briefing", "fresh");
  await expect(latest.locator(".manager-briefing-run-date time")).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: info.outputPath("routine-briefing.png"), fullPage: true });
});
