import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {CalendarDeleteAction} from "./src/components/manager-workspace/CalendarDeleteAction";
import en from "./messages/en.json"; import zh from "./messages/zh-CN.json";
const locale=new URL(location.href).searchParams.get("locale")==="zh-CN"?"zh-CN":"en";
function Fixture(){ const [exists,setExists]=useState(true); const [count,setCount]=useState(0);
return <main style={{padding:16}}><h1>Temporary calendar deletion check</h1><p data-testid="count">{count}</p>{exists&&<CalendarDeleteAction eventId="temporary-only" title={"[TEMP TEST DELETE] "+ "Long temporary calendar title ".repeat(8)} locale={locale} onDelete={async id=>{if(id!=="temporary-only")throw Error("Wrong target");setCount(v=>v+1)}} onDeleted={()=>setExists(false)}/>}</main>}
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={locale} messages={locale==="en"?en:zh}><Fixture/></NextIntlClientProvider>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',} });
  script = result.outputFiles[0].text;
});
for(const width of [390,1280]) for(const locale of ["en","zh-CN"]) test("calendar delete "+locale+" "+width, async({page},info)=>{
  await page.setViewportSize({width,height:844});
  await page.route("http://calendar-delete.test/**",route=>route.fulfill({contentType:"text/html",body:'<html><body style="margin:0"><div id="root"></div></body></html>'}));
  await page.goto("http://calendar-delete.test/?locale="+locale);
  await page.addStyleTag({content:css}); await page.addScriptTag({content:script});
  const label=locale==="en"?"Delete event":"删除活动",cancel=locale==="en"?"Cancel":"取消";
  let nativeDialogs=0; page.on("dialog",async dialog=>{nativeDialogs++;await dialog.dismiss()});
  const trigger=page.getByRole("button",{name:label,exact:true});
  await trigger.click(); const dialog=page.getByRole("dialog");
  await expect(dialog).toBeVisible(); await expect(dialog).toBeInViewport();
  await expect(dialog.getByRole("button",{name:cancel,exact:true})).toBeInViewport();
  await expect(dialog.getByRole("button",{name:label,exact:true})).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:info.outputPath("calendar-delete-confirmation.png")});
  await dialog.getByRole("button",{name:cancel,exact:true}).click();
  await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  await expect(page.getByTestId("count")).toHaveText("0");
  await trigger.click(); await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  await trigger.click(); await dialog.getByRole("button",{name:label,exact:true}).click();
  await expect(dialog).toHaveCount(0); await expect(trigger).toHaveCount(0);
  await expect(page.getByTestId("count")).toHaveText("1"); expect(nativeDialogs).toBe(0);
});
