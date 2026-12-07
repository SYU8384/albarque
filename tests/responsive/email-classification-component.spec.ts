import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
const script = buildSync({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {MailStatusControls, EmailClassificationReview} from "./src/components/manager-workspace/EmailClassificationControls";
import en from "./messages/en.json";
import zh from "./messages/zh-CN.json";
function Fixture() {
 const [triage,setTriage]=useState({queue:"to_do",disposition:"inbox",priority:"medium",source:"fallback",reason:"Deterministic fallback triage.",reviewState:"delayed",labels:[],suggestedLabels:[],dismissedLabels:[],flags:[],userLockedFields:[],version:2,summary:"Application",suggestedAction:"Submit"});
 return <aside className="om-sheet om-triage-sheet" role="dialog"><div className="om-sheet-header"><h2>Details</h2></div><div className="om-sheet-body om-triage-sheet-body"><section className="om-detail-section"><div className="om-message-triage-row"><MailStatusControls triage={triage} onChange={async patch=>setTriage(current=>({...current,...patch}))}/></div></section><EmailClassificationReview triage={triage} onReanalyze={async()=>setTriage(current=>({...current,reviewState:"completed",source:"agent",reason:"Please proceed with the application."}))}/></div></aside>;
}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={window.fixtureLocale} messages={window.fixtureLocale==="en"?en:zh}><Fixture/></NextIntlClientProvider>);
` }, bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',} }).outputFiles[0].text;

for (const locale of ["en", "zh-CN"]) for (const width of [360, 393, 1280]) {
 test(`classification controls remain reachable at ${width}px in ${locale}`, async ({page}, info) => {
  await page.setViewportSize({width,height:851});
  await page.setContent(`<style>${css}</style><div id="root"></div>`);
  await page.evaluate(value => { (window as unknown as {fixtureLocale:string}).fixtureLocale = value; }, locale);
  await page.addScriptTag({content:script});
  const workflow=page.getByRole("combobox",{name:locale==="en"?"Mail status":"邮件状态"});
  const step=page.getByRole("combobox",{name:locale==="en"?"Next step":"下一步"});
  await expect(workflow).toHaveValue("suggestions");
  const panel=page.getByRole("dialog");
  await expect(panel).toHaveCSS("transform","none");
  const panelBox=(await panel.boundingBox())!;
  expect(panelBox.x).toBeGreaterThanOrEqual(0);expect(panelBox.y).toBeGreaterThanOrEqual(0);
  expect(panelBox.x+panelBox.width).toBeLessThanOrEqual(width);expect(panelBox.y+panelBox.height).toBeLessThanOrEqual(851);
  await step.selectOption("needs_reply");
  await expect(workflow.locator('option[value="waiting"]')).toHaveCount(0);
  await workflow.selectOption("fyi");
  await expect(step).toHaveCount(0);
  await workflow.selectOption("suggestions");
  await expect(step).toHaveValue("needs_reply");
  await page.getByRole("button",{name:locale==="en"?"Reanalyze":"重新分析",exact:true}).click();
  await expect(page.getByRole("status")).toHaveText(locale==="en"?"Reviewed by Manager":"Manager 已分析");
  for (const select of await page.getByRole("combobox").all()) {
   const box=await select.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("classification.png"),fullPage:true});
 });
}
