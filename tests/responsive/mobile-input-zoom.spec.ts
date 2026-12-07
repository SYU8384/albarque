import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

// iOS Safari zooms the page when a focused field's text is under 16px. A
// component-module rule (e.g. inbox search at 13px) must not win on touch phones.
const fixture = `
  <style>${css}</style>
  <style>.module-small { font-size: 13px; } .module-chip { font-size: 0.82rem; }</style>
  <main>
    <input id="search" class="om-input module-small" placeholder="Search mail" />
    <textarea id="composer" class="om-textarea module-chip">Hi</textarea>
    <select id="sort" class="om-select module-small"><option>Newest first</option></select>
    <div id="editor" contenteditable="true" class="module-small">Note</div>
    <input id="check" type="checkbox" class="module-small" />
    <button id="button" class="om-button module-small">Save</button>
  </main>
`;

async function fontSizes(page: Page) {
  return page.evaluate(() => Object.fromEntries(
    ["search", "composer", "sort", "editor", "check", "button"].map(id => [
      id,
      getComputedStyle(document.getElementById(id)!).fontSize,
    ]),
  ));
}

test.describe("touch phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

  test("text fields are at least 16px so iOS does not zoom on focus", async ({ page }) => {
    await page.setContent(fixture);
    expect(await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches)).toBe(true);
    const sizes = await fontSizes(page);
    expect(sizes.search).toBe("16px");
    expect(sizes.composer).toBe("16px");
    expect(sizes.sort).toBe("16px");
    expect(sizes.editor).toBe("16px");
    expect(sizes.check).toBe("13px");
    expect(sizes.button).toBe("13px");
  });
});

test("desktop and narrow mouse windows keep component field sizes", async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 393, height: 851 }]) {
    await page.setViewportSize(viewport);
    await page.setContent(fixture);
    const sizes = await fontSizes(page);
    expect(sizes.search).toBe("13px");
    expect(sizes.sort).toBe("13px");
  }
});
