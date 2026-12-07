import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

declare global {
  interface Window {
    lastAvatarAction: { kind: string; name?: string };
  }
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

for (const locale of ["en", "zh-CN"]) for (const theme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`relationship avatars ${locale} ${width}px ${theme}`, async ({ page }, info) => {
    const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React,{useState} from "react";
      import {createRoot} from "react-dom/client";
      import {NextIntlClientProvider} from "next-intl";
      import {RelationshipAvatar} from "./src/components/relationships/RelationshipAvatar";
      import {RelationshipCard} from "./src/components/relationships/RelationshipCard";
      import messages from "./messages/${locale}.json";
      function Fixture(){
        const[contact,setContact]=useState({id:"person",label:"Clara Prescott",kind:"other",entityType:"person",status:"active",notes:"",email:"prescott@hollin.jp",updatedAt:"2026-11-09",avatarMode:"manual",hasManualAvatar:true,hasAutomaticAvatar:true,avatarUpdatedAt:"v1"});
        async function changed(){
          const action=window.lastAvatarAction;
          setContact(current=>({...current,avatarMode:action?.kind==="initials"?"initials":action?.kind==="automatic"?"auto":"manual",hasManualAvatar:true,avatarUpdatedAt:String(Date.now())}));
        }
        return <NextIntlClientProvider locale="${locale}" messages={messages}><main style={{maxWidth:760,margin:"auto",padding:12}}><RelationshipCard contact={contact} onOpen={()=>{}} onPatchColor={async()=>{}}/><section className="om-relationship-profile-top" style={{marginTop:12}}><div className="om-relationship-profile-heading"><RelationshipAvatar contact={contact} variant="profile" editable onChanged={changed}/><div className="om-relationship-profile-name"><h2 className="om-relationship-detail-title">Clara Prescott</h2><p className="sub">Hollin University</p></div></div></section></main></NextIntlClientProvider>;
      }
      window.fetch=async(input,options)=>{
        const body=options?.body;
        if(body && typeof body.arrayBuffer==="function"){window.lastAvatarAction={kind:"upload",name:String(body.name??"")};return Response.json({saved:true});}
        const action=JSON.parse(String(body??"{}")).action;window.lastAvatarAction={kind:action};return Response.json({saved:true,available:true});
      };
      createRoot(document.getElementById("root")).render(<Fixture/>);
    ` }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", loader: { ".css": "empty", ".module.css": "empty" }, define: { "process.env.NODE_ENV": '"production"', "process.env": "{}",} });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.route("https://avatar.fixture/**", route => {
      if (route.request().url().includes("/api/relationships/person/avatar")) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
      return route.fulfill({ contentType: "text/html", body: `<html data-theme="${theme}"><style>${readFileSync("src/app/globals.css", "utf8")}</style><div id="root"></div></html>` });
    });
    await page.goto("https://avatar.fixture/relationships");
    await page.addScriptTag({ content: result.outputFiles[0].text });
    await expect(page.locator(".om-relationship-card-avatar img")).toBeVisible();
    const trigger = page.getByRole("button", { name: locale === "en" ? "Change profile photo" : "更改头像" });
    await trigger.click();
    await expect(page.getByRole("dialog", { name: locale === "en" ? "Profile photo options" : "头像选项" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("avatar-menu.png"), fullPage: true });
    await page.getByRole("button", { name: locale === "en" ? "Use initials" : "使用姓名首字母" }).click();
    await expect(trigger).toHaveText("MK");
    expect(await page.evaluate(() => window.lastAvatarAction)).toMatchObject({ kind: "initials" });
    await trigger.click();
    await page.getByRole("button", { name: locale === "en" ? "Use automatic photo" : "使用自动照片" }).click();
    await expect(trigger.locator("img")).toBeVisible();
    expect(await page.evaluate(() => window.lastAvatarAction)).toMatchObject({ kind: "automatic" });
    await trigger.click();
    await page.locator('input[type="file"]').setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: PNG });
    await expect(trigger.locator("img")).toBeVisible();
    expect(await page.evaluate(() => window.lastAvatarAction)).toMatchObject({ kind: "upload", name: "avatar.png" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath("avatar.png"), fullPage: true });
  });
}
