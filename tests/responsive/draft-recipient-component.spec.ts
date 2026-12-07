import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/email/draft-recipient-editor.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React,{useRef} from "react";import {createRoot} from "react-dom/client";
import {DraftRecipientEditor} from "./src/components/email/draft-recipient-editor";
function Fixture(){const ref=useRef(null);return <main style={{padding:16,maxWidth:760,margin:"auto"}}><article className="email-draft-card"><h2>Reply draft</h2><DraftRecipientEditor ref={ref} disabled={false} draft={{id:"draft",draftKind:"reply",fromEmail:"sender@example.com",senderEmail:"self@example.com",toEmail:"sender@example.com",ccEmails:["office@example.com"],bccEmails:[],replyMode:"reply_all",replyRecipients:{toEmails:["sender@example.com"],ccEmails:["office@example.com"]},updatedAt:"reviewed"}}/><textarea aria-label="Reply body" defaultValue="Thank you for the invitation."/><button onClick={()=>{try{window.snapshot=ref.current.snapshot();document.getElementById("result").textContent="Saved";}catch(e){document.getElementById("result").textContent=e.message;}}}>Save</button><p id="result" role="status"/></article></main>}
createRoot(document.getElementById("root")).render(<Fixture/>);
` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',}, plugins: [{ name: "css", setup(build) { build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })); } }] });
  script = result.outputFiles[0].text;
});
for (const width of [390, 1280]) test(`editable draft recipients at ${width}px`, async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width, height: 900 });
  await page.setContent(`<style>${css}</style><div id="root"></div>`);
  await page.addScriptTag({ content: script });
  await expect(page.getByRole("combobox", { name: "To", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Bcc", exact: true }).click();
  await page.getByRole("combobox", { name: "Bcc", exact: true }).fill("private@example.com");
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: "To", exact: true }).fill("another-recipient-with-a-long-address@example.com");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect(await page.evaluate(() => (window as any).snapshot)).toMatchObject({ toEmails: ["sender@example.com", "another-recipient-with-a-long-address@example.com"], ccEmails: ["office@example.com"], bccEmails: ["private@example.com"], replyMode: "custom" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const card = await page.locator(".email-draft-card").boundingBox();
  for (const control of await page.locator(".email-draft-recipient-editor .om-recipient-control").all()) {
    const box = await control.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width);
  }
  await expect(page.getByRole("button", { name: "Remove another-recipient-with-a-long-address@example.com" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("edited-recipients.png"), fullPage: true });
  await page.getByRole("button", { name: "Sender only", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Remove private@example.com" })).toHaveCount(0);
  await page.getByRole("button", { name: "Reply all", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove office@example.com" })).toBeVisible();
  await page.getByRole("combobox", { name: "To", exact: true }).fill("invalid");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid To");
  await expect(page.getByRole("combobox", { name: "To", exact: true })).toHaveValue("invalid");
  expect(errors).toEqual([]);
});
