import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/today/today.css", "utf8");

for (const touch of [false, true]) {
  test.describe(touch ? "Touch buttons" : "Desktop buttons", () => {
    test.use({ hasTouch: touch, viewport: { width: touch ? 390 : 1280, height: 900 } });
    test("shares page density, preserves Inbox and responds to client navigation", async ({ page }) => {
      await page.setContent(`<style>${css}</style>
        <div class="om-app-shell" data-button-density="compact">
          <main class="om-main"><section class="om-today"><div class="om-main-header-actions">
            <button id="today" class="om-button om-button-primary">Chat with Mina</button>
            <button id="done" class="om-button om-button-secondary">Done</button>
          </div></section>
          <section class="om-work-calendar-actions"><button id="calendar" class="om-button om-button-primary">Chat with Mina</button></section>
          <section><button id="project" class="om-button om-button-primary">Chat with Mina</button></section>
          <section class="om-today-inbox-reader"><button id="embedded" class="om-button om-button-secondary">Inbox action</button></section>
          </main>
        </div>
        <section role="dialog"><button id="portal" class="om-button om-button-primary">Save</button></section>`);
      const styles = (id: string) => page.locator("#" + id).evaluate(element => {
        const s = getComputedStyle(element);
        return { height: element.getBoundingClientRect().height, font: s.fontSize, padding: s.padding, background: s.backgroundColor, color: s.color };
      });
      const today = await styles("today");
      expect(today.height).toBe(touch ? 44 : 30);
      for (const id of ["calendar", "project", "done", "portal"]) {
        const actual = await styles(id);
        expect(actual.height).toBe(touch ? 44 : 30);
        if (!touch) { expect(actual.font).toBe("12px"); expect(actual.padding).toBe("3px 9px"); }
        if (["calendar", "project"].includes(id)) {
          expect(actual.background).toBe(today.background);
          expect(actual.color).toBe(today.color);
        }
      }
      const embedded = await styles("embedded");
      if (!touch) expect(embedded.font).toBe("14px");
      await page.locator(".om-app-shell").evaluate(element => element.setAttribute("data-button-density", "inbox"));
      const inbox = await styles("project");
      expect(inbox.font).toBe("14px");
      expect(inbox.height).toBeGreaterThanOrEqual(touch ? 44 : 36);
      expect(await styles("embedded")).toEqual(embedded);
      await page.locator(".om-app-shell").evaluate(element => element.setAttribute("data-button-density", "compact"));
      expect(await styles("project")).toEqual(today);
      await page.locator("#today").focus();
      await expect(page.locator("#today")).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(touch ? 390 : 1280);
    });
  });
}

test("compact preference reduces structural spacing without changing reading controls", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(`<html data-density="comfortable"><style>${css}</style><body><header class="om-main-header"></header><main class="om-main-scroll"><section class="om-card"><label class="om-field">Name</label></section><nav class="om-settings-nav"><a class="om-settings-nav-link" href="#">Account</a></nav></main></body></html>`);
  const metrics = () => page.evaluate(() => ({
    cardPadding: getComputedStyle(document.querySelector(".om-card")!).padding,
    headerPadding: getComputedStyle(document.querySelector(".om-main-header")!).padding,
    fieldMargin: getComputedStyle(document.querySelector(".om-field")!).marginBottom,
    navHeight: getComputedStyle(document.querySelector(".om-settings-nav-link")!).minBlockSize,
  }));
  expect(await metrics()).toEqual({ cardPadding: "16px", headerPadding: "12px 16px", fieldMargin: "12px", navHeight: "44px" });
  await page.evaluate(() => document.documentElement.dataset.density = "compact");
  expect(await metrics()).toEqual({ cardPadding: "12px", headerPadding: "8px 12px", fieldMargin: "8px", navHeight: "36px" });
});
