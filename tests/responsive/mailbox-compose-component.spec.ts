import { fromPickerCss, fromPickerPlugin } from "./from-picker-fixture";
import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/manager-workspace/inbox/mailbox-panel.module.css", "utf8");
css += fromPickerCss;
let script: string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";
import {NextIntlClientProvider} from "next-intl";
import {StandaloneMailboxPanel} from "./src/components/manager-workspace/inbox/mailbox-panel";
window.fetch=async(url)=>String(url).includes("/api/email/accounts")?Response.json({enabled:true,accounts:[{id:"work",email:"research.account.with.a.long.address@example.com",status:"connected",draftingOverrides:{closingPhrase:"Best,",signatureName:"Work EN",languageOverrides:{ja:{closingPhrase:"よろしくお願いいたします。",signatureName:"林"}}}}]}):Response.json({signature:{closingPhrase:"Best,",signatureName:"Personal"},recipients:[{email:"alice@example.com",displayName:"Alice"},{email:"bob@example.com",displayName:"Bob"}]});
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={{}}><StandaloneMailboxPanel initialMode="compose" onClose={()=>{}} onDraftSaved={()=>{}}/></NextIntlClientProvider>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"',"process.env":"{}"},plugins:[fromPickerPlugin,{name:"fixture",setup(b){
 b.onLoad({filter:/mailbox-panel\.module\.css$/},()=>({contents:'export default {fromAccount:"fromAccount",recipientDisclosure:"recipientDisclosure",recipientDesktopToggle:"recipientDesktopToggle",composeBody:"composeBody",composeFooter:"composeFooter",deliveryActions:"deliveryActions"}',loader:"js"}));
 b.onLoad({filter:/ManagerWorkspaceProvider\.tsx$/},()=>({contents:'export const useManagerWorkspace=()=>({workspace:{emailDraftingPreferences:{closingPhrase:"Best,",signatureName:"Personal"}}});',loader:"js"}));
 b.onLoad({filter:/ApprovalInbox\.tsx$/},()=>({contents:'export const ApprovalInbox=()=>null;',loader:"js"}));
 b.onLoad({filter:/inbox\/compose\.tsx$/},()=>({contents:'export {RecipientInput,toComposeRecipients} from "./recipient-input"; export const SentMessageDetail=()=>null;',loader:"js"}));
 }}]});script=result.outputFiles[0].text;
});
for(const width of [320,390,1280])test(`compose signature and query-only recipients at ${width}px`,async({page},info)=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.setViewportSize({width,height:width === 320 ? 568 : 900});await page.route("https://compose-fixture.test/",route=>route.fulfill({contentType:"text/html",body:`<style>${css}</style><div id="root"></div>`}));await page.goto("https://compose-fixture.test/");await page.addScriptTag({content:script});
 await expect.poll(()=>errors).toEqual([]);
 const from=page.getByRole("button",{name:/^From /});await from.click();await page.getByRole("dialog",{name:"Choose a sender"}).getByRole("button",{name:/research.account.with.a.long.address@example.com/}).click();await expect(page.getByLabel("Signature name")).toHaveValue("Work EN");
 expect((await from.boundingBox())!.height).toBeGreaterThanOrEqual(44);await from.focus();await expect(from).toBeFocused();
 if (width === 320) {
   const disclosure = page.getByRole("button", { name: "Cc / Bcc", exact: true });
   await expect(disclosure).toHaveAttribute("aria-expanded", "false");
   expect((await disclosure.boundingBox())!.height).toBeGreaterThanOrEqual(44);
   await disclosure.click();
   await expect(page.getByRole("combobox", { name: "Cc", exact: true })).toBeVisible();
   await expect(page.getByRole("combobox", { name: "Bcc", exact: true })).toBeVisible();
   await disclosure.click();
   await expect(page.getByRole("combobox", { name: "Bcc", exact: true })).toBeHidden();
   const send = page.getByRole("button", { name: "Send", exact: true });
   await send.scrollIntoViewIfNeeded();
   await expect(send).toBeInViewport();
 }
 const to=page.getByRole("combobox",{name:"To",exact:true});await to.focus();await expect(page.getByRole("listbox")).toHaveCount(0);await page.keyboard.press("ArrowDown");await expect(page.getByRole("listbox")).toHaveCount(0);
 await to.fill("ali");await expect(page.getByRole("option",{name:/Alice/})).toBeVisible();await expect(page.getByRole("option",{name:/Bob/})).toHaveCount(0);await page.keyboard.press("Escape");await expect(page.getByRole("listbox")).toHaveCount(0);
 await to.fill("");await expect(page.getByRole("listbox")).toHaveCount(0);
 await page.getByLabel("Message",{exact:true}).fill("栗田　先生");await expect(page.getByLabel("Signature name")).toHaveValue("林");
 await page.getByRole("group",{name:"Email signature",exact:true}).locator("summary").click();
 await page.getByLabel("Signature name").fill("Custom");await page.getByLabel("Message",{exact:true}).fill("Thank you.");await expect(page.getByLabel("Signature name")).toHaveValue("Custom");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await from.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("compose.png"),fullPage:true});expect(errors).toEqual([]);
});
