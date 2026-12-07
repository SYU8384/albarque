import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/email/mail-accounts.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
import React from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";import{MailAccountsPanel}from"./src/components/email/MailAccountsPanel";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";import ja from "./messages/ja.json";
const account={id:"11111111-1111-4111-8111-111111111111",email:"owner@example.com",provider:"gmail",transport:"gmail_api",status:"connected",enabled:true,aiEnabled:false,automation_revision:0,sync_actions:false,import_since:"2026-10-22T00:00:00Z",last_sync_at:null,last_error:null};
let triage=null;window.mailCalls=[];
window.fetch=async(url,options={})=>{const method=options.method??"GET";window.mailCalls.push({url:String(url),method,body:options.body});
 if(String(url).endsWith("/recent-triage"))return Response.json({recentTriage:triage});
 if(method==="PATCH"){const body=JSON.parse(options.body);account.aiEnabled=body.aiEnabled;account.automation_revision++;if(body.recentTriageDays)triage={id:"r",days:body.recentTriageDays,from:"",through:"",createdAt:"",expiresAt:"",queued:40,sorted:12,remaining:28,limited:false,status:"sorting"};return Response.json({ok:true,recentTriage:"accepted"});}
 if(String(url).includes("oauth/address"))return Response.json({pending:false});
 return Response.json({enabled:true,additionalProviders:false,providers:{gmail:{available:true}},accounts:[account]});};
const messages={en,"zh-CN":zh,ja}[window.fixtureLocale];
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={window.fixtureLocale} messages={messages}><main style={{padding:16,maxWidth:800,margin:"auto"}}><MailAccountsPanel/></main></NextIntlClientProvider>);
`,
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    loader: { ".css": "empty", ".module.css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  script = result.outputFiles[0].text;
});
const copy = {
  en: { ai: "Automatic AI assistance", choice: "Also sort recent mail", on: "Turn on", progress: "Sorting recent mail: 12 of 40" },
  "zh-CN": { ai: "自动 AI 辅助", choice: "同时整理近期邮件", on: "开启", progress: "正在整理近期邮件：12 / 40" },
  ja: { ai: "AIによる自動支援", choice: "最近のメールも整理する", on: "オンにする", progress: "最近のメールを整理中：12 / 40" },
} as const;
for (const width of [390, 1280])
  for (const locale of ["en", "zh-CN", "ja"] as const)
    test(`turning on Automatic AI asks about recent mail (${locale}, ${width}px)`, async ({ page }, info) => {
      const text = copy[locale];
      await page.setViewportSize({ width, height: 844 });
      await page.setContent(`<style>${css}body{margin:0}input,select{max-width:100%;box-sizing:border-box}</style><div id="root"></div>`);
      await page.evaluate(value => { (window as unknown as { fixtureLocale: string }).fixtureLocale = value; }, locale);
      const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
      await page.addScriptTag({ content: script });
      await page.locator(".om-account-summary").first().click();
      const ai = page.getByRole("checkbox", { name: text.ai, exact: true });
      await expect(ai).not.toBeChecked();
      await ai.check();
      const choice = page.getByRole("combobox", { name: text.choice, exact: true });
      await expect(choice).toHaveValue("7");
      // Nothing is saved until the owner confirms the choice.
      expect(await page.evaluate(() => (window as unknown as { mailCalls: { method: string }[] }).mailCalls.filter(call => call.method === "PATCH").length)).toBe(0);
      await choice.selectOption("3");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`choice-${locale}-${width}.png`) });
      await page.getByRole("button", { name: text.on, exact: true }).click();
      await expect(page.getByText(text.progress)).toBeVisible();
      const patch = await page.evaluate(() => (window as unknown as { mailCalls: { method: string; body?: string }[] }).mailCalls.find(call => call.method === "PATCH")?.body);
      expect(JSON.parse(patch ?? "{}")).toEqual({ aiEnabled: true, recentTriageDays: 3 });
      await expect(ai).toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`progress-${locale}-${width}.png`) });
      expect(errors).toEqual([]);
    });
