import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

let script: string, css: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React,{useState} from "react";import {createRoot} from "react-dom/client";
      import {NextIntlClientProvider} from "next-intl";
      import {MailAccountPicker} from "./src/components/email/MailAccountPicker";
      const accounts=[{id:"personal",email:"yuchenfixture6@gmail.com",provider:"gmail",status:"connected",enabled:true},{id:"work",email:"research.account.with.long.name@example.com",provider:"outlook",status:"connected",enabled:true},{id:"old",email:"hello@example.com",provider:"qq",status:"disconnected",enabled:false}];
      function App(){const [ids,setIds]=useState([]),[primary,setPrimary]=useState("personal");return <NextIntlClientProvider locale={window.fixtureLocale} messages={{}}><main style={{padding:16}}><h2>Albarque</h2><div style={{display:"flex",justifyContent:"flex-end",gap:8}}><MailAccountPicker accounts={accounts} selectedIds={ids} primaryAccountId={primary} onApply={async(next,p)=>{window.pickerSaved={ids:next,primary:p};setIds(next);setPrimary(p);}}/><button className="om-button om-button-primary">+</button></div><hr/><p>合作项目确认</p><p>下周会议安排</p></main></NextIntlClientProvider>}
      createRoot(document.getElementById("root")).render(<App/>);
    ` },
    bundle: true, write: false, outfile: "mail-picker-fixture.js", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css = readFileSync("src/app/globals.css", "utf8") + result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});

for (const [width, locale] of [[320,"en"],[390,"zh-CN"],[1280,"en"]] as const) {
  test(`account picker applies selection while preserving primary at ${width}px ${locale}`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const zh = locale === "zh-CN";
    await page.setViewportSize({ width, height: 900 });
    await page.route("http://albarque.test/**", route => route.fulfill({
      contentType: "text/html",
      body: route.request().url().endsWith("/settings/email")
        ? "<h1>Email account settings</h1>"
        : `<style>${css}body{margin:0}</style><div id="root"></div>`,
    }));
    await page.goto("http://albarque.test/inbox");
    await page.evaluate(locale => { (window as unknown as { fixtureLocale: string }).fixtureLocale = locale; }, locale);
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: zh ? "全部邮箱" : "All accounts", exact: true }).click();
    const dialog=page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.getByRole("checkbox", { name: /hello@example.com/ }).uncheck();
    const only=page.getByRole("button", { name: zh ? "仅显示 research.account.with.long.name@example.com" : "Show only research.account.with.long.name@example.com", exact:true });
    await expect(only).toBeEnabled();
    await only.click();
    await expect(only).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: /research.account.with.long.name@example.com/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /yuchenfixture6@gmail.com/ })).not.toBeChecked();
    expect(await page.evaluate(()=>(window as unknown as {pickerSaved:unknown}).pickerSaved)).toEqual({ids:["work"],primary:"personal"});
    await page.getByRole("checkbox", { name: /yuchenfixture6@gmail.com/ }).check();
    await expect(page.getByRole("checkbox", { name: /yuchenfixture6@gmail.com/ })).toBeChecked();
    const box=await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x+box!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:info.outputPath("account-picker.png"),fullPage:true});
    await expect(page.getByRole("button", { name: zh ? "应用" : "Apply", exact:true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: zh ? "取消" : "Cancel", exact:true })).toHaveCount(0);
    await expect(only).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const trigger = page.getByRole("button",{name:zh ? "2 个邮箱" : "2 accounts",exact:true});
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(()=>(window as unknown as {pickerSaved:unknown}).pickerSaved)).toEqual({ids:["work","personal"],primary:"personal"});
    await trigger.click();
    await page.getByRole("link", {name:zh ? "管理邮箱" : "Manage accounts"}).click();
    await expect(page).toHaveURL("http://albarque.test/settings/email");
    await expect(page.getByRole("heading", {name:"Email account settings"})).toBeVisible();
    expect(errors).toEqual([]);
  });
}
