import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps long plain-text email links visible within a phone reading pane", async ({ page }) => {
  const ticketUrl = "https://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890";
  await page.setViewportSize({ width: 393, height: 851 });
  await page.setContent(`
    <style>${css}</style>
    <article class="om-email-thread-item">
      <div class="om-email-thread-body">Your ticket:<br><a href="${ticketUrl}">${ticketUrl}</a></div>
    </article>
  `);

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    linkWidth: document.querySelector(".om-email-thread-body a")!.getBoundingClientRect().width,
  }));

  expect(layout.scrollWidth).toBe(layout.clientWidth);
  expect(layout.linkWidth).toBeLessThanOrEqual(393);
});
