import { expect, test, type Page } from "@playwright/test";

const compactViewports = [
  { width: 393, height: 851 },
  { width: 768, height: 1024 }
];

test.describe("responsive navigation shell", () => {
  test("keeps the shared drawer visible and the page overflow-free at phone, tablet, and desktop sizes", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop", "One browser project covers the explicit responsive viewport matrix.");

    await page.goto("/mockups?surface=inbox");

    for (const viewport of compactViewports) {
      await page.setViewportSize(viewport);
      await expect(page.locator(".om-mobile-tabs")).toHaveCount(0);
      await expectNoHorizontalPageOverflow(page);

      await page.getByRole("button", { name: "Open menu" }).click();
      const drawer = page.getByRole("dialog", { name: "Navigation menu" });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator(".om-sidebar")).toHaveCount(0);

      for (const destination of [
        "Manager",
        "Inbox",
        "Review",
        "Work",
        "Opportunities",
        "Relationships",
        "Knowledge",
        "Settings"
      ]) {
        await expect(drawer.getByRole("button", { name: destination, exact: true })).toBeVisible();
      }

      const box = await drawer.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThan(250);
      expect(box?.height).toBe(viewport.height);
      await expectNoHorizontalPageOverflow(page);

      await drawer.getByRole("button", { name: "Close navigation" }).click();
      await expect(drawer).toHaveCount(0);
    }

    await page.setViewportSize({ width: 393, height: 851 });
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("dialog", { name: "Navigation menu" }).getByRole("button", { name: "Opportunities", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Opportunities" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Navigation menu" })).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(".om-sidebar")).toBeVisible();
    await expect(page.locator(".om-mobile-tabs")).toHaveCount(0);
    await expectNoHorizontalPageOverflow(page);
  });
});

async function expectNoHorizontalPageOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }))).toEqual(expect.objectContaining({
    clientWidth: page.viewportSize()?.width
  }));
  const widths = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(widths.scrollWidth).toBeLessThanOrEqual(widths.clientWidth);
}
