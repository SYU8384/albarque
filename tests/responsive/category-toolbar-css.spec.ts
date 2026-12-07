import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

for (const width of [393, 900, 1280]) {
  for (const overflow of [false, true]) {
    test(`category buttons align at ${width}px with overflow=${overflow}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(`
        <style>${css}
          /* Force a classic, space-consuming scrollbar in headless Chromium. */
          .om-category-chip-strip { scrollbar-width: auto; }
          .om-category-chip-strip::-webkit-scrollbar { height: 16px; }
          .om-category-chip-strip::-webkit-scrollbar-thumb { background: #888; }
        </style>
        <div class="om-inbox-controls">
          <div class="om-inbox-primary-rails">
            <div class="om-inbox-filters om-category-filter-rail">
              <div class="om-category-menu"><button class="om-filter-chip om-category-menu-trigger">Customize</button></div>
              <div class="om-category-chip-strip" aria-label="Displayed categories">
                ${Array.from({ length: overflow ? 12 : 1 }, (_, i) => `<button class="om-filter-chip om-category-pinned-chip">Category ${i}(118)</button>`).join("")}
              </div>
            </div>
            <div class="om-inbox-filters om-inbox-workflow-rail">
              <button class="om-filter-chip">Suggestions</button><button class="om-filter-chip">Important</button>
            </div>
          </div>
        </div>
      `);
      const layout = await page.evaluate(() => {
        const strip = document.querySelector<HTMLElement>(".om-category-chip-strip")!;
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON();
        return {
          customize: box(".om-category-menu-trigger"),
          category: box(".om-category-pinned-chip"),
          workflow: box(".om-inbox-workflow-rail .om-filter-chip"),
          scrolls: strip.scrollWidth > strip.clientWidth,
          scrollbarHeight: strip.offsetHeight - strip.clientHeight,
        };
      });
      expect(layout.scrolls).toBe(overflow);
      expect(layout.scrollbarHeight).toBe(overflow ? 16 : 0);
      expect(Math.abs(layout.customize.top - layout.category.top)).toBeLessThanOrEqual(1);
      // The current Refine layout stacks category and workflow rows at every width.
      expect(layout.category.bottom).toBeLessThan(layout.workflow.top);
      if (overflow) {
        const scrolled = await page.locator(".om-category-chip-strip").evaluate((element) => {
          element.scrollLeft = element.scrollWidth;
          const last = element.lastElementChild!.getBoundingClientRect();
          const strip = element.getBoundingClientRect();
          return { left: last.left, right: last.right, stripLeft: strip.left, stripRight: strip.right, scrollLeft: element.scrollLeft };
        });
        expect(scrolled.scrollLeft).toBeGreaterThan(0);
        expect(scrolled.left).toBeGreaterThanOrEqual(scrolled.stripLeft - 1);
        expect(scrolled.right).toBeLessThanOrEqual(scrolled.stripRight + 1);
        const customize = await page.locator(".om-category-menu-trigger").boundingBox();
        expect(customize!.x).toBe(layout.customize.x);
        expect(customize!.y).toBe(layout.customize.y);
      }
    });
  }
}

for (const width of [390, 1280]) test(`category editor stays above an open email at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.setContent(`<style>${css}</style>
    <section class="om-inbox-reading-pane" data-mobile-open="true">Open email</section>
    <div class="om-sheet-overlay om-category-manager-overlay"><div class="om-sheet om-category-manager"><button id="category-save" class="om-button">Save category</button></div></div>`);
  const button = page.getByRole("button", { name: "Save category" });
  await button.click({ timeout: 3000 });
  const receivesClicks = await button.evaluate(element => {
    const box = element.getBoundingClientRect();
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return target === element || element.contains(target);
  });
  expect(receivesClicks).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});