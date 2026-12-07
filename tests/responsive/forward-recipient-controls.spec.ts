import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps multi-recipient forward controls usable without phone overflow", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.setContent([
    "<style>", css, "</style>",
    '<main style="padding: 10px;"><div class="om-forward-draft-form">',
    '<div class="om-forward-recipient-row">',
    '<div class="om-recipient-field"><span>Forward to</span><div class="om-recipient-control">',
    '<span class="om-recipient-chip"><span>recipient@example.com</span><button type="button">×</button></span>',
    '<input aria-label="Forward to" placeholder="recipient@example.com" />',
    "</div></div>",
    '<div class="om-forward-recipient-actions"><button class="om-button-link" type="button">Cc</button><button class="om-button-link" type="button">Bcc</button></div>',
    "</div>",
    '<div class="om-recipient-field"><span>Cc</span><div class="om-recipient-control">',
    '<span class="om-recipient-chip"><span>copy@example.com</span><button type="button">×</button></span>',
    '<input aria-label="Cc" />',
    "</div></div>",
    '<div class="om-recipient-field"><span>Bcc</span><div class="om-recipient-control">',
    '<span class="om-recipient-chip"><span>private@example.com</span><button type="button">×</button></span>',
    '<input aria-label="Bcc" />',
    "</div></div>",
    "</div></main>",
  ].join(""));

  const layout = await page.evaluate(() => {
    const form = document.querySelector<HTMLElement>(".om-forward-draft-form")!;
    const control = document.querySelector<HTMLElement>(".om-recipient-control")!;
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(".om-recipient-control input"));
    const formBox = form.getBoundingClientRect();
    return {
      formLeft: formBox.left,
      formRight: formBox.right,
      controlHeight: control.getBoundingClientRect().height,
      inputWidths: inputs.map((input) => input.getBoundingClientRect().width),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });

  expect(layout.formLeft).toBeGreaterThanOrEqual(0);
  expect(layout.formRight).toBeLessThanOrEqual(360);
  expect(layout.controlHeight).toBeGreaterThanOrEqual(42);
  expect(layout.inputWidths.every((width) => width > 0)).toBe(true);
  expect(layout.scrollWidth).toBe(layout.clientWidth);
});
