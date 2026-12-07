import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
let css = readFileSync("src/app/globals.css", "utf8");
test.beforeAll(async () => {
 const result = await build({ entryPoints: ["tests/responsive/calendar-intake.fixture.tsx"], outfile: "calendar-floating-fixture.js", bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "next-link", setup(b) {
 b.onResolve({ filter: /^next\/(?:link|navigation)$/ }, (args) => ({ path: args.path, namespace: "fixture" })); b.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({ contents: args.path === "next/link" ? 'import React from "react"; export default function Link({children,...props}){return <a {...props}>{children}</a>}' : 'export function useSearchParams(){return new URLSearchParams(window.location.search);}', loader: "tsx", resolveDir: process.cwd() }));
 } }] }); script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text; css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});
for (const width of [390, 1280]) for (const locale of ["en", "zh-CN"]) for (const theme of ["light", "dark"]) test(`calendar intake ${width} ${locale} ${theme}`, async ({ page }, info) => {
 const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
 await page.setViewportSize({ width, height: 950 });
 await page.route("http://calendar.test/**", route => route.fulfill({ contentType: "text/html", body: `<html data-theme="${theme}"><body style="margin:0;padding:16px"><div id="root"></div></body></html>` }));
 await page.goto("http://calendar.test/?locale="+locale); await page.addStyleTag({ content: css+"html,body{height:auto;overflow:auto}" }); await page.addScriptTag({ content: script });
 const zh = locale === "zh-CN", add = zh ? "添加日程" : "Add event";
 // The phone agenda adds its own Add event button after the header one (om-calendar-mobile-agenda-add); use the header button.
 await page.getByRole("button", { name: add, exact: true }).first().click();
 const manual = page.locator(".om-calendar-local-editor");
 await expect(manual.locator(".om-calendar-event-form")).toBeVisible();
 await expect(page.getByRole("dialog")).toHaveCount(0);
 await manual.getByRole("button", { name: zh ? "关闭" : "Close", exact: true }).click();
 await page.getByRole("button", { name: zh ? "与 Mina 聊聊" : "Chat with Mina", exact: true }).click();
 const intake = page.locator(".om-calendar-intake");
 await expect(page.getByRole("dialog", { name: "Mina" })).toBeVisible();
 await page.screenshot({ path: info.outputPath("chat-first.png") });
 const message = intake.getByLabel(zh ? "给 Mina 留言" : "Message Mina"), send = intake.getByRole("button", { name: zh ? "发送消息" : "Send message" });
 await message.fill("missing"); await send.click(); await expect(intake.getByText("What time does it end?")).toBeVisible();
 await expect(intake.getByRole("button", { name: add, exact: true })).toBeDisabled();
 await message.fill("It ends at 4pm"); await send.click(); await expect(intake.getByRole("button", { name: add, exact: true })).toBeEnabled();
 expect(await page.evaluate(() => (window as any).saves)).toHaveLength(0);
 await intake.getByRole("button", { name: zh ? "编辑" : "Edit", exact: true }).click();
 const eventLocation = intake.getByLabel(zh ? "地点" : "Location", { exact: true });
 await expect(eventLocation).toHaveValue("Room 302");
 const options = intake.locator(".om-calendar-event-options");
 await expect(options).toHaveJSProperty("open", false);
 await expect(options.locator("textarea")).toBeHidden();
 await expect(page.locator(".om-calendar-scheme")).toBeVisible();
 await expect(page.locator(".om-calendar-connection")).toBeVisible();
 await page.mouse.move(0, 0);
 await page.screenshot({ path: info.outputPath("event-location.png"), fullPage: width === 1280 });
 await eventLocation.fill("Room 405");
 await intake.locator('.om-calendar-event-form input').first().fill("Edited seminar");
 await intake.getByRole("button", { name: zh ? "更新草稿" : "Update draft" }).click();
 await intake.getByRole("button", { name: add, exact: true }).click(); await expect(intake.getByRole("status")).toHaveText(zh ? "日程已添加到日历。" : "Events added to your calendar.");
 expect(await page.evaluate(() => (window as any).saves[0])).toMatchObject({ title: "Edited seminar", colorId: "9", location: "Room 405" });
 await intake.locator('input[type="file"]').setInputFiles({ name: "schedule.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
 await expect(intake.locator(".om-calendar-intake-images img")).toBeVisible(); await expect(send).toBeEnabled(); await send.click();
 await expect(intake.locator(".om-calendar-intake-draft")).toHaveCount(2);
 expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.url.includes("/intake")).at(-1).body.images[0].dataUrl)).toMatch(/^data:image\/jpeg;base64,/);
 await page.screenshot({ path: info.outputPath("picture-drafts.png") });
 await intake.getByRole("button", { name: zh ? "添加 2 项日程" : "Add 2 events" }).click(); await expect(intake.getByRole("status")).toHaveText(zh ? "日程已添加到日历。" : "Events added to your calendar.");
 expect(await page.evaluate(() => (window as any).saves.map((s: any) => s.colorId))).toEqual(["9", "9", "11"]);
 await page.getByRole("button", { name: zh ? "关闭对话" : "Close chat", exact: true }).click();
 await expect(intake).toBeHidden();
 await page.getByRole("button", { name: add, exact: true }).first().click();
 await expect(manual.locator(".om-calendar-event-form")).toBeVisible();
 const manualOptions = manual.locator(".om-calendar-event-options");
 await expect(manualOptions).toHaveJSProperty("open", false);
 await expect(manual.getByLabel(zh ? "地点" : "Location", { exact: true })).toBeVisible();
 await manualOptions.locator("summary").press("Enter");
 await expect(manualOptions.locator("textarea")).toBeVisible();
 await manual.getByRole("combobox", { name: zh ? "日程类型" : "Event type", exact: true }).selectOption("health");
 await expect(manual.getByRole("radio", { name: "Tomato", exact: true })).toHaveAttribute("aria-checked", "true");
 expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await manual.getByRole("button", { name: zh ? "关闭" : "Close", exact: true }).click();
 await expect(page.locator(".om-calendar-scheme")).toBeVisible();
 expect(errors).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`scrolls the Calendar inside the workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 480 });
    await page.clock.setFixedTime(new Date("2026-11-05T12:00:00Z"));
    await page.setContent(`
      <div class="om-app-shell">
        <header class="om-brand-header">Albarque</header>
        <main class="om-main">
          <section id="root" class="om-primary-surface" data-primary-surface="calendar"></section>
        </main>
      </div>
    `);
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });

    const lastWeek = page.locator(".om-month-week").last();
    const scheme = page.locator(".om-calendar-scheme");
    await expect(lastWeek).not.toBeInViewport();
    await expect(scheme).toBeVisible();

    await page.locator(".om-month-grid").hover({ position: { x: 20, y: 60 } });
    await page.mouse.wheel(0, 5000);

    await expect(scheme.locator(".om-calendar-scheme-rule").last()).toBeInViewport();
    await expect(page.locator(".om-brand-header")).toBeInViewport();
  });
}

for (const width of [390,1280]) test(`pastes pictures, attaches documents and finishes while dismissed at ${width}px`,async({page},info)=>{
 await page.setViewportSize({width,height:900});
 await page.route("http://calendar.test/**",route=>route.fulfill({contentType:"text/html",body:'<html data-theme="light"><body style="margin:0;padding:16px"><div id="root"></div></body></html>'}));
 await page.goto("http://calendar.test/?locale=en");await page.addStyleTag({content:css});await page.addScriptTag({content:script});
 await page.getByRole("button",{name:"Chat with Mina",exact:true}).click();const dialog=page.getByRole("dialog",{name:"Mina"});
 const box=(await dialog.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width);expect(box.y+box.height).toBeLessThanOrEqual(900);
 await page.getByRole("textbox",{name:"Message Mina"}).evaluate(element=>{
  const encoded="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  const bytes=Uint8Array.from(atob(encoded),character=>character.charCodeAt(0));const transfer=new DataTransfer();transfer.items.add(new File([bytes],"pasted-schedule.png",{type:"image/png"}));
  element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:transfer,bubbles:true,cancelable:true}));
 });
 await expect(dialog.getByRole("img",{name:"pasted-schedule.png"})).toBeVisible();
 await dialog.locator('input[type="file"]').setInputFiles({name:"agenda.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.7\nFixture schedule")});
 await expect(dialog.getByText("agenda.pdf",{exact:true})).toBeVisible();await expect(dialog.locator("img")).toHaveCount(1);
 await page.evaluate(()=>{(window as any).holdCalendarDraft=true});await dialog.getByRole("button",{name:"Send message"}).click();
 await page.waitForFunction(()=>typeof (window as any).finishCalendarDraft==="function");
 const payload=await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.url.includes("/intake")).at(-1).body);
 expect(payload.images).toHaveLength(1);expect(payload.documents).toMatchObject([{name:"agenda.pdf",contentType:"application/pdf"}]);
 await page.locator(".om-work-calendar-header h2").click();await expect(dialog).toBeHidden();
 await page.evaluate(()=>(window as any).finishCalendarDraft());await expect(page.getByLabel("New response")).toBeVisible();expect(await page.evaluate(()=>(window as any).saves)).toHaveLength(0);
 await page.getByRole("button",{name:/^Chat/}).click();await expect(dialog.locator(".om-calendar-intake-draft")).toHaveCount(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath("floating-calendar-attachments.png")});
});
