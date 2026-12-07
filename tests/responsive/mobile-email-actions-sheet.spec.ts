import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

for (const viewport of [
  { width: 360, height: 800 },
  { width: 393, height: 851 },
]) {
  test(`keeps the Inbox email actions sheet reachable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.setContent(`
      <style>${css}</style>
      <div class="om-mobile-email-action-sheet-shell">
        <button class="om-mobile-email-action-sheet-overlay" aria-label="Close email actions" type="button"></button>
        <section aria-label="Email actions for sender@example.com: a deliberately long Inbox subject" class="om-mobile-email-action-sheet" role="dialog">
          <div class="om-mobile-email-action-sheet-header">
            <div><strong>Email actions</strong><span class="om-mobile-email-action-sheet-subject">sender@example.com: a deliberately long Inbox subject that must not widen this sheet</span></div>
            <button class="om-button" type="button">Close</button>
          </div>
          <div class="om-mobile-email-action-sheet-list" role="menu">
            <button class="om-button om-email-card-action" role="menuitem" type="button">Reply</button>
            <button class="om-button om-email-card-action" role="menuitem" type="button">Analyze</button>
            <button class="om-button om-email-card-action" role="menuitem" type="button">Forward</button>
            <button class="om-button om-email-card-action" role="menuitem" type="button">Move</button>
            <button class="om-button om-email-card-action" role="menuitem" type="button">More</button>
          </div>
        </section>
      </div>
    `);

    const layout = await page.evaluate(() => {
      const sheet = document.querySelector<HTMLElement>(".om-mobile-email-action-sheet")!;
      const subject = document.querySelector<HTMLElement>(".om-mobile-email-action-sheet-subject")!;
      const actions = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const box = sheet.getBoundingClientRect();
      return {
        sheetLeft: box.left,
        sheetRight: box.right,
        sheetBottom: box.bottom,
        sheetHeight: box.height,
        subjectScrollWidth: subject.scrollWidth,
        subjectClientWidth: subject.clientWidth,
        actionHeights: actions.map((action) => action.getBoundingClientRect().height),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

    expect(layout.sheetLeft).toBeGreaterThanOrEqual(0);
    expect(layout.sheetRight).toBeLessThanOrEqual(viewport.width + 1);
    expect(layout.sheetBottom).toBeLessThanOrEqual(viewport.height + 1);
    expect(layout.sheetHeight).toBeLessThanOrEqual(viewport.height * 0.7 + 1);
    expect(layout.subjectScrollWidth).toBeGreaterThan(layout.subjectClientWidth);
    expect(layout.actionHeights.every((height) => height >= 52)).toBe(true);
    expect(layout.scrollWidth).toBe(layout.clientWidth);
  });
}