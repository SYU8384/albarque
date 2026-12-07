import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
test.use({ hasTouch: true });
const css=readFileSync("src/app/globals.css","utf8");
const script=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {WorkSuggestions} from "./src/components/manager-workspace/WorkSuggestions";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
const locale=window.testLocale||"en";
const messages=locale==="zh-CN"?zh:en;
import {personalAssessment} from "./src/lib/work-suggestion-fixture";
const categories=[{id:"github",name:"GitHub"},{id:"vercel",name:"Vercel"},{id:"research",name:"研究のプロジェクトと長いカテゴリ名"}];
window.fetch=async(url)=>new Response(JSON.stringify(String(url).includes("suggestion-settings")?{preferences:{globalMode:"balanced",rules:[]},categories,visibility:{categories:{github:false,vercel:true,research:true},showUncategorized:true}}:{counts:{for_you:2,consider:0},categories,hasUncategorized:false,page:1,hasMore:false,suggestions:[1,2].map(n=>({proposalId:"p"+n,mutationId:"m"+n,title:n===1?"Review the Vercel deployment before sharing the preview":"Decide whether the ERIA session is worth attending",summary:"Check the build and confirm the next step. ".repeat(6),source:{id:"m",sender:"sender@example.com",subject:"A long source subject ".repeat(8),receivedAt:"2026-09-09"},packet:{updatedAt:"v1"},assessedAt:"v1",destination:n===2?"consider":"for_you",categories:[categories[1]],assessment:personalAssessment(n===2?{helpKind:"decide",explanation:"The email invites you to an information session. We can weigh the requirements and questions before you choose.",basis:"optional_opportunity",ownership:"none",ownershipEvidence:[],action:"Decide whether the session is worth attending",relevance:"The session concerns your project.",relevanceEvidence:[{messageId:"m",quote:"You are invited to the project information session."}],missingInformation:["Confirm the session requirements before deciding."]}:{action:"Review the Vercel deployment before sharing",relevance:"The sender asks you to review the deployment.",ownershipEvidence:[{messageId:"m",quote:"Please review the Vercel deployment before sharing."}],relevanceEvidence:[{messageId:"m",quote:"Please review the Vercel deployment before sharing."}],missingInformation:["Confirm which deployment to review."]})}))}));
createRoot(document.getElementById("root")!).render(<NextIntlClientProvider locale={locale} messages={messages}><main className="om-commitment-desk"><WorkSuggestions onHelp={()=>{window.helpStarted=true;}} onPreview={()=>{window.sourceOpened=true;}} onTaskAdded={async()=>{}} onRejectedChange={()=>{}}/><section className="om-commitment-todos"><h2>To-do</h2><p>Your accepted tasks appear here.</p></section></main></NextIntlClientProvider>);
`},bundle:true,write:false,format:"iife",platform:"browser",define:{"process.env.NODE_ENV":'"production"',},jsx:"automatic"}).outputFiles[0].text;
for(const width of [360,393,1280]){
 test("actual Work rows stack and controls remain usable at "+width,async({page},info)=>{
  await page.setViewportSize({width,height:1000});await page.setContent(`<style>${css}</style><div id="root"></div>`);await page.addScriptTag({content:script});
  await expect(page.getByRole("button",{name:"Review the Vercel deployment before sharing the preview",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Vercel",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Uncategorized",exact:true})).toHaveCount(0);
  const cards=page.locator(".om-work-suggestion-row");const a=await cards.nth(0).boundingBox();const b=await cards.nth(1).boundingBox();
  expect(b!.y).toBeGreaterThanOrEqual(a!.y+a!.height);expect(Math.abs(b!.x-a!.x)).toBeLessThan(1);
  const todos=await page.locator(".om-commitment-todos").boundingBox();expect(todos!.y).toBeGreaterThan(b!.y+b!.height);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("work.png"),fullPage:true});
  await page.getByRole("button",{name:"Settings",exact:true}).click();await expect(page.getByRole("checkbox",{name:/GitHub/})).not.toBeChecked();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.getByRole("button",{name:"Close",exact:true}).click();
  const prompt=page.getByRole("button",{name:"Review the Vercel deployment before sharing the preview",exact:true});
  await prompt.focus(); await expect(page.getByRole("tooltip")).toBeVisible();
  const tooltip=await page.getByRole("tooltip").boundingBox(); expect(tooltip!.x+tooltip!.width).toBeLessThanOrEqual(width); expect(tooltip!.y+tooltip!.height).toBeLessThanOrEqual(1000);
  await page.mouse.move(tooltip!.x+20,tooltip!.y+20); await page.waitForTimeout(400); await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape"); await expect(page.getByRole("tooltip")).toHaveCount(0);
  if(width<=600) await prompt.tap(); else await prompt.click(); const panel=page.getByRole("dialog"); await expect(panel).toBeVisible();
  expect(await page.evaluate(()=>Boolean((window as any).helpStarted))).toBe(false);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const box=await panel.boundingBox(); if(width<=600){expect(box!.y).toBeGreaterThan(0);expect(Math.round(box!.y+box!.height)).toBe(1000);}
  await expect(panel.getByRole("region",{name:"Why this suggestion?"})).toBeVisible();
  await expect(panel.getByText("Please review the Vercel deployment before sharing.",{exact:true})).toBeVisible();
  await expect(panel.getByText("Confirm which deployment to review.")).toBeVisible();
  await panel.getByRole("region",{name:"Why this suggestion?"}).getByRole("button",{name:"View source"}).click();
  expect(await page.evaluate(()=>Boolean((window as any).sourceOpened))).toBe(true);
  await page.screenshot({path:info.outputPath("help.png"),fullPage:true});
  await page.getByRole("button",{name:"Close suggestion",exact:true}).focus(); await page.keyboard.press("Shift+Tab");
  await expect(panel.getByRole("button",{name:"Dismiss",exact:true})).toBeFocused();
  await page.keyboard.press("Tab"); await expect(page.getByRole("button",{name:"Close suggestion",exact:true})).toBeFocused();
  await page.keyboard.press("Escape"); await expect(panel).toHaveCount(0); await expect(prompt).toBeFocused();
  await prompt.click(); await page.getByRole("button",{name:"Help me prepare",exact:true}).click();
  expect(await page.evaluate(()=>Boolean((window as any).helpStarted))).toBe(true); await expect(panel).toHaveCount(0);
 });
}

for (const [locale,width] of [["en",1280],["zh-CN",360]] as const) {
 test("decision help remains readable in "+locale, async ({page},info) => {
  await page.setViewportSize({width,height:900});
  await page.setContent(`<style>${css}</style><div id="root"></div>`);
  await page.evaluate(locale=>{(window as any).testLocale=locale;if(locale==="en")document.documentElement.setAttribute("data-theme","dark");},locale);
  await page.addScriptTag({content:script});
  await page.getByRole("button",{name:"Decide whether the ERIA session is worth attending",exact:true}).click();
  const action=page.getByRole("button",{name:locale==="en"?"Help me decide":"帮我做决定",exact:true});
  await expect(action).toBeVisible();
  await expect(page.getByRole("region",{name:locale==="en"?"Why this suggestion?":"为什么会有这条建议？"})).toBeVisible();
  await expect(page.getByText("Confirm the session requirements before deciding.")).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("decision-help.png"),fullPage:true});
  await action.click();expect(await page.evaluate(()=>Boolean((window as any).helpStarted))).toBe(true);
 });
}
