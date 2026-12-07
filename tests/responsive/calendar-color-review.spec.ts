import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script = "";
const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/updates-highlight.css", "utf8");
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";
import{UpdateCalendarColorReview}from"./src/components/manager-workspace/UpdateCalendarColorReview";
const locale=new URLSearchParams(location.search).get("locale")||"en";
window.writes=[];window.fetch=async(url,init)=>{if(init?.method==="POST"){const body=JSON.parse(init.body);window.writes.push(body);return Response.json({status:body.action==="apply_color"?"color_applied":"color_kept"});}return Response.json({comparison:{kind:"color",suggestedCategory:"Personal & leisure",suggestedColorId:"3",matchedKeyword:"concert",events:[{id:"a",title:"Jason Mraz concert — Tokyo Garden Theater",colorId:"10",canEdit:true}]},revision:"reviewed",dismissed:false});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={{}}><main style={{maxWidth:760,margin:"auto",padding:16}}><UpdateCalendarColorReview id="fixture" disabled={false}/></main></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
  script = result.outputFiles[0].text;
});
for (const locale of ["en", "ja", "zh-CN"]) for (const width of [390, 1280]) for (const dark of [false, true]) {
  test(`calendar color approval ${locale} ${width} ${dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://color-review.fixture/**", route => route.fulfill({ contentType: "text/html", body: `<html ${dark ? 'data-theme="dark"' : ""}><style>${css}</style><div id="root"></div></html>` }));
    await page.goto("https://color-review.fixture/?locale=" + locale); await page.addScriptTag({ content: script });
    const apply = page.getByRole("button", { name: locale === "ja" ? "ルールの色を適用" : locale === "zh-CN" ? "应用方案颜色" : "Apply scheme color", exact: true });
    const keep = page.getByRole("button", { name: locale === "ja" ? "現在の色を保持" : locale === "zh-CN" ? "保留现有颜色" : "Keep existing color", exact: true });
    await expect(apply).toBeEnabled(); await expect(keep).toBeVisible();
    expect(await page.evaluate(() => (window as any).writes)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const button of [apply, keep]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (locale === "en" && !dark) await page.screenshot({ path: `artifacts/previews/calendar-color-review-${width}.png`, fullPage: true });
    await (width === 390 ? keep : apply).click();
    await expect(page.getByRole("status")).toBeVisible();
    expect(await page.evaluate(() => (window as any).writes)).toEqual([{ action: width === 390 ? "keep_color" : "apply_color", revision: "reviewed" }]);
  });
}
