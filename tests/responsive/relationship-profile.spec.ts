import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

for (const locale of ["en", "zh-CN"]) for (const theme of ["light", "dark"] as const) for (const width of [390, 1280]) {
  test(`person profile ${locale} ${width}px ${theme}`, async ({ page }, info) => {
    const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { NextIntlClientProvider } from "next-intl";
      import { RelationshipCardDetail } from "./src/components/relationships/RelationshipCardDetail";
      import messages from "./messages/${locale}.json";
      const organization={id:"org",label:"Hollin University",kind:"other",entityType:"organization",status:"active",notes:"",updatedAt:"2026-11-01"};
      const person={id:"person",label:"Clara Prescott",localizedLabels:{ja:"プレスコット クララ","zh-CN":"玛丽莎·凯勒姆"},kind:"other",entityType:"person",status:"active",email:"prescott@hollin.jp",relationshipToUser:"Research collaborator",relationshipSummary:"Collaborating on the urban studies research workshop.",notes:"Prefers a concise agenda before each meeting.",nextFollowUpAt:"2026-11-14T12:00:00.000Z",affiliations:[{id:"role",personId:"person",organizationId:"org",title:"Researcher",status:"current",isPrimary:true,updatedAt:"2026-11-01"}],updatedAt:"2026-11-03"};
      window.fetch=async()=>Response.json({relationship:person,relatedProjects:[{id:"project",title:"Research workshop",status:"active",updatedAt:"2026-11-03",sharedEmailCount:2}],relatedContacts:[],detail:{sourceEmails:[{id:"mail",sender:"Clara",subject:"Workshop agenda",receivedAt:"2026-11-03",aiSummary:"Prof. Prescott confirmed Friday’s workshop review. Bring the updated draft."}],sourceRefs:[],linked:{relationships:[],opportunities:[],projects:[],tasks:[],calendarItems:[]},timeline:[]}});
      createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="${locale}" messages={messages}><main style={{maxWidth:1100,margin:"auto",padding:12}}><RelationshipCardDetail contactId="person" contacts={[organization,person]} onPatchColor={async()=>{}} onPatchFollowUp={async()=>{}} onSave={async(id,patch)=>{Object.assign(person,patch);}} chatOwner="fixture-owner"/></main></NextIntlClientProvider>);
    ` }, bundle: true, outdir: "/tmp/albarque-profile-bundle", write: false, platform: "browser", format: "iife", jsx: "automatic", loader: { ".css": "css" }, define: { "process.env.NODE_ENV": '"production"', "process.env": "{}",} });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 1000 });
    await page.route("https://profile.fixture/**", route => route.fulfill({ contentType: "text/html", body: `<html data-theme="${theme}"><style>${readFileSync("src/app/globals.css", "utf8")}\n${result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? ""}</style><div id="root"></div></html>` }));
    await page.goto("https://profile.fixture/relationships/person");
    await page.addScriptTag({ content: result.outputFiles.find(file => file.path.endsWith(".js"))!.text });
    await expect(page.getByRole("heading", { level: 2 }).getByText(locale === "en" ? "Clara Prescott" : "玛丽莎·凯勒姆", { exact: true })).toBeVisible();
    await expect(page.getByText("Researcher", { exact: true })).toBeVisible();
    await expect(page.locator(".om-relationship-profile-notes")).toHaveCount(0);
    await page.getByRole("button", { name: locale === "en" ? "Edit" : "编辑", exact: true }).click();
    await page.getByLabel(locale === "en" ? "Relationship context" : "关系背景", { exact: true }).fill("Research collaborator");
    await page.getByRole("button", { name: locale === "en" ? "Save relationship" : "保存关系", exact: true }).click();
    await expect(page.locator(".om-relationship-profile-context")).toContainText("Research collaborator");
    expect(new URL(page.url()).pathname).toBe("/relationships/person");
    await page.getByRole("button", { name: locale === "en" ? "Chat with Mina" : "与 Mina 聊聊" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const composer = page.getByRole("textbox", { name: locale === "en" ? "Message Mina" : "给 Mina 留言" });
    await composer.fill("What should I remember?");
    await page.getByRole("button", { name: locale === "en" ? "Close chat" : "关闭对话" }).click();
    await page.getByRole("button", { name: locale === "en" ? "Chat with Mina" : "与 Mina 聊聊" }).click();
    await expect(composer).toHaveValue("What should I remember?");
    await page.getByRole("button", { name: locale === "en" ? "Close chat" : "关闭对话" }).click();
    await expect(page.getByRole("button", { name: /Research workshop/ })).toBeVisible();
    await page.getByRole("button", { name: locale === "en" ? "Reschedule" : "重新安排" }).click();
    await expect(page.getByLabel(locale === "en" ? "Remind me on" : "提醒日期")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByText("Prof. Prescott confirmed Friday’s workshop review. Bring the updated draft.", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath("profile.png"), fullPage: true });
  });
}
