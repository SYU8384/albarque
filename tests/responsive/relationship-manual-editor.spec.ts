import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let bundle: string;
test.beforeAll(async () => {
  bundle = (await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import React,{useState} from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
    import messages from "./messages/en.json";import {RelationshipsObjectList} from "./src/components/relationships/RelationshipsObjectList";
    const organization={id:"org-1",label:"Example University",kind:"other",entityType:"organization",status:"active",location:"Tokyo, Japan",email:"office@example.edu",notes:"",updatedAt:"2026-10-17T00:00:00Z"};
    const member={id:"person-2",label:"Member Person",kind:"other",entityType:"person",status:"active",notes:"",updatedAt:"2026-10-17T00:00:00Z",affiliations:[{id:"aff-1",personId:"person-2",organizationId:"org-1",title:"Associate Professor",status:"current",isPrimary:true,updatedAt:"2026-10-17T00:00:00Z"}]};
    function Fixture(){const [editing,setEditing]=useState(false);return <NextIntlClientProvider locale="en" messages={messages}><main style={{padding:16,maxWidth:900}}><RelationshipsObjectList contacts={[organization,member]} allContacts={[organization,member]} emptyTitle="Empty" emptyDescription="" onOpen={()=>setEditing(true)} onPatchColor={async()=>{}}/>{editing?<p role="status">Manual editor selected</p>:null}</main></NextIntlClientProvider>};createRoot(document.getElementById("root")).render(<Fixture/>);
  `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty", ".module.css": "empty"},define:{"process.env.NODE_ENV":'"production"', "process.env":"{}",}})).outputFiles[0].text;
});
for(const width of [320,390,1280])for(const theme of ["light","dark"] as const)test(`saved relationships expose polished card actions at ${width}px in ${theme} theme`,async({page},info)=>{
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",route=>route.request().isNavigationRequest()?route.fulfill({contentType:"text/html",body:`<style>${readFileSync("src/app/globals.css","utf8")}</style><div id="root"></div>`}):route.abort());
  await page.setViewportSize({width,height:900});await page.goto("https://relationships.albarque.test/");await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);await page.addScriptTag({content:bundle});
  const card=page.locator(".om-relationship-card").first();
  expect(errors).toEqual([]);
  await expect(page.locator(".om-relationship-card")).toHaveCount(2);
  await expect(card.locator(".om-relationship-card-kind")).toHaveCount(0);
  await expect(card).not.toContainText("active");
  await expect(card.locator(".om-relationship-card-organization")).toContainText("Tokyo, Japan");
  const memberCard=page.locator(".om-relationship-card").nth(1);
  await expect(memberCard.locator(".om-relationship-card-organization")).toContainText("Example University");
  await expect(memberCard.locator(".om-relationship-card-organization")).toContainText("Associate Professor");
  const orgCard=page.locator(".om-relationship-card").first();
  await expect(orgCard).toContainText("Member Person");
  await expect(orgCard).toContainText("1 person");
  const more=page.getByRole("button",{name:"More actions for Example University"});
  await more.click();await expect(page.getByRole("dialog",{name:"Pick frame color"})).toBeVisible();
  await page.keyboard.press("Escape");await expect(page.getByRole("dialog",{name:"Pick frame color"})).toHaveCount(0);await expect(more).toBeFocused();
  await page.screenshot({path:info.outputPath("directory.png"),fullPage:true});
  await page.getByRole("button",{name:"Open Example University",exact:true}).click();await expect(page.getByRole("status")).toHaveText("Manual editor selected");
  await expect(page.locator(".om-relationship-card-body").first()).toBeVisible();
  await expect(page.getByRole("button",{name:"Open",exact:true})).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});