import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
for (const locale of ["en", "zh-CN"]) for (const width of [390, 1280]) {
  test(`memory conflict answer ${locale} ${width}px`, async ({ page }, info) => {
    const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {NextIntlClientProvider} from 'next-intl';
import {MemoryConflictAnswer} from './src/components/manager-workspace/MemoryConflictAnswer';
import {MemoryReviewContext} from './src/components/manager-workspace/MemoryReviewContext'; import messages from './messages/${locale}.json';
const entry={id:'review',revision:3,bodyMd:'Claim A: GSPS. Claim B: SPSE. Which unit hosts the doctoral program?',reconciliation:{kind:'conflict',reason:'Two source claims disagree.',sources:[{sourceLabel:'Program notice',sourceType:'gmail',evidenceQuote:'GSPS registration notice'}],targets:[{id:'saved',revision:1,title:'Saved program',bodyMd:'Doctoral student at Hollin.'}]}};
window.requests=[]; window.reloads=0;window.fetch=async(url,init)=>{const body=JSON.parse(init.body);window.requests.push({url,body});if(url.endsWith('/preview'))return new Response(JSON.stringify({preview:{token:'signed-preview',title:'Doctoral program',bodyMd:'The doctoral program is GSPS, Urban Studies.'}}));return new Response(JSON.stringify({error:'MEMORY_STALE_REVIEW: sources changed; preview your answer again.'}),{status:409});};
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale='${locale}' messages={messages}><article className='om-memory-review-card'><h3>GSPS or SPSE?</h3><MemoryReviewContext entry={entry}/><MemoryConflictAnswer entry={entry} busy={false} onSaved={async()=>{window.reloads++}} onDiscard={()=>{}}/></article></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" } });
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    await page.setViewportSize({ width, height: 900 }); await page.setContent(`<style>${css}</style><div id='root' style='max-width:900px;margin:auto;padding:12px'></div>`); await page.addScriptTag({ content: result.outputFiles[0].text });
    const label = locale === "en" ? "Your answer" : "你的回答";
    await page.getByLabel(label).fill("My doctoral program is GSPS, Urban Studies. SPSE is a teaching affiliation.");
    await expect(page.getByRole("button", { name: /^Remember$/ })).toHaveCount(0);
    await page.getByRole("button", { name: locale === "en" ? "Preview corrected memory" : "预览修正后的记忆", exact: true }).click();
    const preview = page.getByLabel(locale === "en" ? "Corrected memory" : "修正后的记忆", { exact: true }); await expect(preview).toHaveValue(/GSPS/);
    await preview.fill("My doctoral program is GSPS; SPSE is a teaching affiliation.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath("conflict-preview.png"), fullPage: true });
    await page.getByRole("button", { name: locale === "en" ? "Save corrected memory" : "保存修正后的记忆", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("sources changed"); await expect(preview).toHaveValue(/teaching affiliation/); await expect(page.getByLabel(label)).toHaveValue(/My doctoral/);
    await page.getByRole("button", { name: locale === "en" ? "Later" : "稍后处理", exact: true }).click(); await page.getByRole("button", { name: locale === "en" ? "Continue answering" : "继续回答" }).click(); await expect(preview).toHaveValue(/teaching affiliation/);
    const requests = await page.evaluate(() => (window as unknown as { requests: Array<{ body: { expectedRevision: number; token?: string } }> }).requests);
    expect(requests).toHaveLength(2); expect(requests[1].body).toMatchObject({ expectedRevision: 3, token: "signed-preview" }); expect(errors).toEqual([]);
  });
}
