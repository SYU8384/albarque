import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps calendar bars inside their date columns at desktop and phone widths", async ({ page }) => {
  await page.setContent(`
    <style>${css}</style>
    <main style="padding: 12px;">
      <div class="om-month-grid" role="grid">
        ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => `<div class="om-month-weekday">${day}</div>`).join("")}
        <div class="om-month-week" role="row">
          ${Array.from({ length: 7 }, (_, index) => `<div class="om-month-day" role="gridcell"><span class="om-month-day-number">${index + 10}</span></div>`).join("")}
          <div class="om-month-week-events">
            ${Array.from({ length: 7 }, (_, index) => `<button class="om-month-event om-month-event-colored" style="grid-column: ${index + 1}; grid-row: 1; --om-calendar-event-color: #039be5;">A long event title</button>`).join("")}
            <button class="om-month-event om-month-event-colored" style="grid-column: 5 / 8; grid-row: 2; --om-calendar-event-color: #039be5;">Hokkaido</button>
          </div>
        </div>
      </div>
    </main>
  `);

  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 851 });
    const layout = await page.locator(".om-month-grid").evaluate((grid) => {
      const cells = [...grid.querySelectorAll(".om-month-day")].map((cell) => cell.getBoundingClientRect());
      const bars = [...grid.querySelectorAll(".om-month-event")].map((bar) => bar.getBoundingClientRect());
      return {
        singleDayInsets: bars.slice(0, 7).map((bar, index) => [bar.left - cells[index].left, cells[index].right - bar.right]),
        multiDayInsets: [bars[7].left - cells[4].left, cells[6].right - bars[7].right],
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    });
    const inset = width > 620 ? 8 : 3; // phone bars use margin-inline: 3px since 1ec6f1593
    for (const [left, right] of [...layout.singleDayInsets, layout.multiDayInsets]) {
      expect(left).toBeCloseTo(inset, 1);
      expect(right).toBeCloseTo(inset, 1);
    }
    expect(layout.pageOverflow).toBe(false);
  }
});
