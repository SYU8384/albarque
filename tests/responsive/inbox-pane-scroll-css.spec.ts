import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
const css = readFileSync("src/app/globals.css", "utf8");
const source = readFileSync("src/components/manager-workspace/InboxRouteSurface.tsx", "utf8");
// Include the real loading/results wrapper so a broken height chain fails this check.
const wrapper = source.match(/<div([^>]*className="om-inbox-content"[^>]*)>/);
if (!wrapper) throw new Error("The real Inbox loading/results wrapper was not found.");
const attributes = wrapper[1].replace("className=", "class=");
for (const [width, height] of [[1440,900], [1100,720], [940,600], [390,851]]) {
 test(`independent mail scrolling ${width}x${height}`, async ({page}) => {
  await page.setViewportSize({width,height});
  await page.setContent(`<style>${css}body{margin:0}.fixture{height:100dvh;display:flex;flex-direction:column}.header{flex:0 0 56px}.filters{flex:0 0 104px}</style>
   <div class="fixture"><main class="om-main"><header class="header">Inbox</header><div class="om-main-scroll om-inbox-main-scroll"><div class="filters">Search and filters</div><div${attributes}><div class="om-inbox-split-layout">
   <div class="om-inbox-message-list">${Array.from({length:30},(_,i)=>`<div class="om-inbox-list-row"><button class="om-inbox-list-row-button">Message ${i}</button></div>`).join("")}</div>
   <div class="om-inbox-reading-pane" data-mobile-open="true" tabindex="0"><article class="email-draft-card om-email-message-card om-email-reading-pane-card"><div class="email-draft-head"><h3>Research collaboration</h3></div><div class="om-email-card-actions om-email-sticky-actions"><button class="om-button">Reply</button></div>${Array.from({length:80},(_,i)=>`<p>Paragraph ${i}: collaboration details and next steps.</p>`).join("")}<p id="mail-end">End of message</p></article></div></div></div></div></main></div>`);
  const pane=page.locator(".om-inbox-reading-pane"), list=page.locator(".om-inbox-message-list");
  const box=await pane.boundingBox(); expect(box!.y+box!.height).toBeLessThanOrEqual(height+1);
  expect(await pane.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
  await pane.hover(); await page.mouse.wheel(0,450);
  await expect.poll(()=>pane.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  expect(await list.evaluate(el=>el.scrollTop)).toBe(0);
  if(width>900){await list.hover(); await page.mouse.wheel(0,300); await expect.poll(()=>list.evaluate(el=>el.scrollTop)).toBeGreaterThan(0); expect(await page.locator(".om-inbox-main-scroll").evaluate(el=>el.scrollTop)).toBe(0);}
  await pane.focus(); await page.keyboard.press("Control+End");
  await expect(page.locator("#mail-end")).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 });
}