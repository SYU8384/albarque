import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
// Without a viewport meta tag, mobile emulation lays the page out at 980px wide.
const fixture = `
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>${css}</style>
  <div class="om-inbox-bulk-bar" role="toolbar" aria-label="Bulk email actions">
    <label><input type="checkbox" />Select all 1155 matching</label>
  </div>
  <div class="om-inbox-list-row">
    <span class="om-inbox-account-badge"><span class="om-inbox-account-badge-text"><span class="om-inbox-account-badge-local">linwen</span><span class="om-inbox-account-badge-domain">@gmail.com</span></span></span>
  </div>
`;

test.describe("touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("select-all is a 44px target and account badges are readable", async ({ page }) => {
    await page.setContent(fixture);
    const sizes = await page.evaluate(() => {
      const label = document.querySelector<HTMLElement>(".om-inbox-bulk-bar label")!.getBoundingClientRect();
      const box = document.querySelector<HTMLElement>(".om-inbox-bulk-bar input")!.getBoundingClientRect();
      const badge = getComputedStyle(document.querySelector(".om-inbox-account-badge-domain")!).fontSize;
      return { labelHeight: label.height, boxWidth: box.width, boxHeight: box.height, badge };
    });
    expect(sizes.labelHeight).toBeGreaterThanOrEqual(44);
    expect(sizes.boxWidth).toBeGreaterThanOrEqual(20);
    expect(sizes.boxHeight).toBeGreaterThanOrEqual(20);
    expect(parseFloat(sizes.badge)).toBeGreaterThanOrEqual(12);
  });
});

test("desktop keeps the compact select-all and badge", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setContent(fixture);
  const sizes = await page.evaluate(() => ({
    labelHeight: document.querySelector<HTMLElement>(".om-inbox-bulk-bar label")!.getBoundingClientRect().height,
    badge: getComputedStyle(document.querySelector(".om-inbox-account-badge-domain")!).fontSize,
  }));
  expect(sizes.labelHeight).toBeLessThan(44);
  expect(parseFloat(sizes.badge)).toBeLessThan(12);
});
