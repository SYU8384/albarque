import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
for (const locale of ["en", "zh-CN"]) for (const width of [390, 1280]) {
  test(`consolidated review ${locale} ${width}px`, async ({ page }, info) => {
    const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {NextIntlClientProvider} from 'next-intl';
import {UnifiedMemoryPanel} from './src/components/manager-workspace/UnifiedMemoryPanel'; import messages from './messages/${locale}.json';
const suggestion={id:'suggestion',revision:3,status:'suggested',section:'durable_memory',topicTitle:'Hollin doctoral program',bodyMd:'The doctoral program is Hollin GSPS (Urban Studies). Registration notices are routed to this program. Source: https://www.tandfonline.com/doi/full/10.1080/17419166.2026.2617650',sourceLabel:'Chat',reconciliation:{kind:'update',reason:'Combines repeated program details and adds notice routing.',targets:[{id:'saved',revision:2,title:'Hollin program',bodyMd:'Doctoral student at Hollin.'}],sources:[{sourceLabel:'User correction',sourceType:'chat',evidenceQuote:'My graduate school is GSPS, Urban Studies.'},{sourceLabel:'University notice',sourceType:'gmail',evidenceQuote:'GSPS registration notice.'}],supersededIds:['old-review']}};
window.requests=[]; window.fetch=async(url,init)=>{if(init){window.requests.push(JSON.parse(init.body)); return new Response('{}');} return new Response(JSON.stringify({dashboard:{memoryAutoMode:'suggest_only',topics:[],suggestions:[suggestion],events:[]}}));};
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale='${locale}' messages={messages}><UnifiedMemoryPanel userId='browser-memory'/></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
      plugins: [{ name: "navigation-fixture", setup(b) {
        b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "nav", namespace: "fixture" }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "js", contents: "export const usePathname=()=>'/knowledge'; export const useSearchParams=()=>new URLSearchParams('memoryView=review'); export const useRouter=()=>({replace:()=>{}});" }));
      } }],
    });
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(`<style>${css}</style><div id='root'></div>`);
    await page.addScriptTag({ content: result.outputFiles[0].text });
    await expect(page.getByRole("heading", { name: "Hollin doctoral program" })).toBeVisible();
    const current = page.getByText(locale === "en" ? "Current saved memory" : "当前保存的记忆", { exact: true });
    await current.click(); await expect(page.getByText("Doctoral student at Hollin.")).toBeVisible();
    await page.getByText(locale === "en" ? "Sources (2)" : "来源（2）", { exact: true }).click();
    await expect(page.getByText("My graduate school is GSPS, Urban Studies.")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await page.locator(".om-memory-markdown").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true); await page.screenshot({ path: info.outputPath("memory-review.png"), fullPage: true });
    await page.getByRole("button", { name: locale === "en" ? "Revise" : "修订", exact: true }).click();
    await expect(page.locator("textarea.om-memory-review-editor-input")).toHaveValue(/GSPS/);
    await page.getByRole("button", { name: locale === "en" ? "Save to memory" : "保存到记忆", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { requests: Array<{ expectedRevision: number }> }).requests[0]?.expectedRevision)).toBe(3);
    expect(errors).toEqual([]);
  });
}