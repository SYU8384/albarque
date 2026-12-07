import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("commitment desk stacks To-do below suggestions on desktop and phone", async ({ page }) => {
  await page.setContent(`
    <style>${css}</style>
    <div class="om-commitment-desk">
      <section class="om-commitment-suggestions" aria-label="Suggestions">
        <div class="om-commitment-suggestion-rail">
          <article class="om-commitment-suggestion-card">
            <p class="om-commitment-source">sender@example.com</p>
            <h3>A very long suggestion title that should be clamped to two lines instead of growing the whole rail section without any bound whatsoever</h3>
            <p>A very long summary that should be clamped to three lines instead of growing the card. A very long summary that should be clamped to three lines instead of growing the card. A very long summary that should be clamped to three lines instead of growing the card.</p>
            <div class="om-commitment-card-footer"><span>No deadline</span></div>
          </article>
        </div>
      </section>
      <section class="om-commitment-todos" aria-label="To-do">
        <form class="om-commitment-add"><input aria-label="Add a task" /><button type="submit">Add task</button></form>
      </section>
    </div>
  `);

  await page.setViewportSize({ width: 1440, height: 900 });
  const desktop = await page.evaluate(() => {
    const desk = document.querySelector<HTMLElement>(".om-commitment-desk")!;
    const suggestions = document.querySelector<HTMLElement>(".om-commitment-suggestions")!;
    const todos = document.querySelector<HTMLElement>(".om-commitment-todos")!;
    const card = document.querySelector<HTMLElement>(".om-commitment-suggestion-card")!;
    return {
      columns: getComputedStyle(desk).gridTemplateColumns.split(" ").length,
      sideBySide: Math.abs(suggestions.getBoundingClientRect().top - todos.getBoundingClientRect().top) < 8,
      cardHeight: card.getBoundingClientRect().height,
      viewportHeight: window.innerHeight
    };
  });
  expect(desktop.columns).toBe(1);
  expect(desktop.sideBySide).toBe(false);
  // Clamped cards keep the suggestions section compact no matter the count.
  expect(desktop.cardHeight).toBeLessThan(desktop.viewportHeight / 2);

  await page.setViewportSize({ width: 393, height: 851 });
  const mobile = await page.evaluate(() => {
    const desk = document.querySelector<HTMLElement>(".om-commitment-desk")!;
    const suggestions = document.querySelector<HTMLElement>(".om-commitment-suggestions")!;
    const todos = document.querySelector<HTMLElement>(".om-commitment-todos")!;
    return {
      columns: getComputedStyle(desk).gridTemplateColumns.split(" ").length,
      stacked: todos.getBoundingClientRect().top >= suggestions.getBoundingClientRect().bottom - 1
    };
  });
  expect(mobile.columns).toBe(1);
  expect(mobile.stacked).toBe(true);
});
