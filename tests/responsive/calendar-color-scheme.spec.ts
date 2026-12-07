import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { calendarSchemeCopy } from "../../src/components/manager-workspace/calendar-scheme-copy";
let css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ entryPoints: ["tests/responsive/calendar-color-scheme.fixture.tsx"], outfile: "calendar-floating-fixture.js", bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "next-link", setup(builder) {
    builder.onResolve({ filter: /^next\/(?:link|navigation)$/ }, (args) => ({ path: args.path, namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({ contents: args.path === "next/link" ? 'import React from "react"; export default function Link({children,...props}){return <a {...props}>{children}</a>}' : 'export function useSearchParams(){return new URLSearchParams(window.location.search);}', loader: "tsx", resolveDir: process.cwd() }));
  } }] });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text; css += result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "";
});

async function start(page: any, width: number, locale: string, legacy = false, grouped = false, theme = "light") {
  await page.setViewportSize({ width, height: 950 });
  await page.route("http://calendar.test/**", (route: any) => route.fulfill({ contentType: "text/html", body: '<html data-theme="' + theme + '"><body style="margin:0;padding:16px"><div id="root"></div></body></html>' }));
  await page.goto("http://calendar.test/?locale=" + locale + (legacy ? "&legacy=1" : "") + (grouped ? "&grouped=1" : ""));
  await page.addStyleTag({ content: css + "html,body { height:auto; overflow:auto; }" }); await page.addScriptTag({ content: script });
}
// Phones (≤680px) show the month as a date picker and list the selected day in an agenda,
// so an event is checked on its agenda row there and on its month chip elsewhere.
function calendarEvent(page: any, width: number, title: string) {
  return page.locator((width > 680 ? ".om-month-event" : ".om-calendar-mobile-agenda-item") + "[title^=\"" + title + "\"]");
}
function calendarEventTitle(page: any, width: number, title: string) {
  const event = calendarEvent(page, width, title);
  return width > 680 ? event : event.locator(".om-calendar-mobile-agenda-title");
}
async function selectPhoneDay(page: any, width: number, day: number) {
  if (width > 680) return;
  await page.locator(".om-month-day:not(.is-outside) .om-month-day-button")
    .filter({ has: page.locator(".om-month-day-number", { hasText: new RegExp("^" + day + "$") }) }).click();
}
for (const width of [390, 1280]) for (const locale of ["en", "zh-CN", "ja"] as const) for (const theme of ["light", "dark"]) test("simple editor " + locale + " " + width + " " + theme, async ({ page }, info) => {
  const t = calendarSchemeCopy[locale], errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message)); await start(page, width, locale, false, false, theme);
  await selectPhoneDay(page, width, 14);
  const panel = page.locator(".om-calendar-scheme"), medical = calendarEvent(page, width, "Urgent dentist appointment");
  await expect(panel.getByRole("button", { name: t.edit })).toBeEnabled();
  await expect(panel.locator(".om-calendar-scheme-rule")).toHaveCount(7);
  await expect(panel.locator(".om-calendar-scheme-urgency")).toHaveCount(0);
  await panel.getByRole("button", { name: t.edit }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: t.editTitle })).toBeFocused();
  await page.screenshot({ path: info.outputPath("editor-overview.png") });
  await expect(dialog.locator("#scheme-preset, #scheme-mode, [id^=scheme-group-]")).toHaveCount(0);
  await expect(dialog.locator(".om-scheme-urgency")).toHaveCount(0);
  const family = dialog.locator('[data-category-id="family"]');
  await family.getByLabel(t.name, { exact: true }).fill("Home");
  await family.getByLabel(t.keywords).fill("family, coffee, coffee with friends");
  await family.getByRole("button", { name: t.color + " Banana" }).click();
  await expect(family.getByRole("radio", { name: "Cobalt", exact: true }).locator(".om-scheme-swatch")).toHaveCSS("background-color", "rgb(66, 133, 244)");
  await family.getByRole("radio", { name: "Cobalt", exact: true }).click();
  await expect(family.getByRole("button", { name: t.color + " Cobalt" })).toBeFocused();
  await family.getByRole("button", { name: t.color + " Cobalt" }).click();
  await page.screenshot({ path: info.outputPath("color-picker.png") });
  await page.keyboard.press("ArrowRight");
  await expect(family.getByRole("radio", { name: "Lavender", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape"); await expect(dialog).toBeVisible();
  await expect(family.getByRole("radiogroup")).toHaveCount(0);
  await dialog.getByRole("button", { name: t.close }).click(); await expect(dialog).not.toBeVisible();
  await panel.getByRole("button", { name: t.edit }).click();
  await expect(family.getByLabel(t.name, { exact: true })).toHaveValue("Home");
  await expect(family.getByRole("button", { name: t.color + " Lavender" })).toBeVisible();
  await page.keyboard.press("Escape"); await expect(dialog).not.toBeVisible();
  await expect(panel.getByRole("button", { name: t.edit })).toBeFocused();
  await panel.getByRole("button", { name: t.edit }).click();
  await expect(family.getByLabel(t.name, { exact: true })).toHaveValue("Home");
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: t.confirm, exact: true })).toBeFocused();
  await page.keyboard.press("Tab"); await expect(dialog.getByRole("button", { name: t.close })).toBeFocused();
  await dialog.getByRole("button", { name: "+ " + t.add, exact: true }).click();
  const newRow = dialog.locator(".om-scheme-category").last();
  await expect(newRow.getByLabel(t.name, { exact: true })).toBeFocused();
  await newRow.getByLabel(t.name, { exact: true }).fill("Music"); await newRow.getByLabel(t.keywords).fill("piano");
  await newRow.locator("summary").click(); await newRow.getByRole("button", { name: t.disable, exact: true }).click();
  await expect(newRow.getByText(t.inactive, { exact: true })).toBeVisible();
  await newRow.locator("summary").click(); await newRow.getByRole("button", { name: t.enable, exact: true }).click();
  await newRow.locator("summary").click(); await newRow.getByRole("button", { name: t.remove, exact: true }).click();
  await expect(dialog.locator(".om-scheme-category")).toHaveCount(7);
  await page.screenshot({ path: info.outputPath("editor.png") });
  await dialog.getByRole("button", { name: t.confirm, exact: true }).click();
  await expect(dialog.getByRole("button", { name: t.save, exact: true })).toBeEnabled();
  await expect(dialog.getByText(locale === "ja" ? /「coffee」を「Social」から削除/ : locale === "zh-CN" ? /从“Social”移除“coffee”/ : /Remove “coffee” from Social/)).toBeVisible();
  await expect(dialog.getByText(/^Preset:/)).toHaveCount(0);
  await expect(dialog.getByText(/Child rules override/)).toHaveCount(0);
  await expect(dialog.locator(".om-calendar-scheme-preview-event")).toHaveCount(1);
  await dialog.getByLabel(t.showAll + " (3)", { exact: true }).check();
  await expect(dialog.locator(".om-calendar-scheme-preview-event")).toHaveCount(3);
  await dialog.getByRole("combobox", { name: t.keepIn + " “coffee”" }).selectOption("shared");
  await expect(dialog.getByRole("button", { name: t.save, exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).calls.filter((call: any) => call.body?.action === "confirm"))).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const box = await dialog.boundingBox(); expect(box!.width).toBeLessThanOrEqual(width);
  const footer = await dialog.locator("footer").boundingBox(); expect(footer!.y + footer!.height).toBeLessThanOrEqual(951);
  await page.screenshot({ path: info.outputPath("review.png") });
  await dialog.getByRole("button", { name: t.save, exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText(t.saved); await expect(panel.getByRole("button", { name: t.edit })).toBeFocused();
  await expect(panel.getByText("Home", { exact: true })).toBeVisible();
  await expect(medical).toHaveCSS("border-left-color", "rgb(213, 0, 0)");
  await medical.click(); await expect(page.locator(".om-google-event-detail")).toContainText("Health & care");
  await expect(page.locator(".om-google-event-detail .om-calendar-color-dot")).toHaveCSS("background-color", "rgb(213, 0, 0)");
  const saved = await page.evaluate(() => (window as any).calls.find((call: any) => call.body?.action === "confirm").body);
  expect(saved.scheme.sharedKeywords).toContain("coffee");
  expect(saved.scheme.categories.find((item: any) => item.id === "family").colorId).toBe("1");
  await panel.getByRole("button", { name: t.edit }).click();
  await dialog.getByRole("button", { name: t.defaults, exact: true }).click();
  await expect(dialog.locator("#scheme-name-family")).toHaveValue("Family");
  await dialog.getByRole("button", { name: t.cancel, exact: true }).click();
  await expect(panel.getByText("Home", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: t.edit }).click();
  await dialog.getByLabel(t.keywordToggle).uncheck();
  await dialog.getByRole("button", { name: t.confirm, exact: true }).click();
  await dialog.getByRole("button", { name: t.save, exact: true }).click();
  await expect(medical).toHaveCSS("border-left-color", "rgb(97, 97, 97)");
  await expect(calendarEventTitle(page, width, "Urgent dentist appointment")).toHaveText("Urgent dentist appointment");
  expect(errors).toEqual([]);
});

test("existing grouped categories remain flat to edit and retain matching semantics", async ({ page }) => {
  const t = calendarSchemeCopy.en; await start(page, 1280, "en", false, true);
  const panel = page.locator(".om-calendar-scheme");
  await expect(panel.locator(".om-calendar-scheme-rule")).toHaveCount(9);
  await panel.getByRole("button", { name: t.edit }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".om-scheme-category")).toHaveCount(9);
  await expect(dialog.locator("#scheme-name-work-study")).toHaveValue("Work & study");
  await expect(dialog.locator(".om-scheme-category").first().getByText(t.inactive, { exact: true })).toBeVisible();
  await dialog.locator("#scheme-name-family").fill("Home");
  await dialog.getByRole("button", { name: t.confirm, exact: true }).click();
  await dialog.getByRole("button", { name: t.save, exact: true }).click();
  const saved = await page.evaluate(() => (window as any).calls.find((entry: any) => entry.body?.action === "confirm").body.scheme);
  expect(saved.categories[0].enabled).toBe(false);
  expect(saved.categories.filter((item: any) => item.parentId === "work-study")).toHaveLength(2);
  await expect(page.locator('.om-month-event[title^="TA teaching"]')).toHaveCSS("border-left-color", "rgb(97, 97, 97)");
});

test("legacy categories still apply and save with retired urgency settings", async ({ page }) => {
  const t = calendarSchemeCopy.en; await start(page, 1280, "en", true);
  const panel = page.locator(".om-calendar-scheme"), medical = page.locator('.om-month-event[title^="Urgent dentist appointment"]');
  await expect(panel.getByRole("button", { name: t.edit })).toBeEnabled();
  await expect(medical).toHaveCSS("border-left-color", "rgb(213, 0, 0)");
  await panel.getByRole("button", { name: t.edit }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(t.legacyNote)).toBeVisible();
  await dialog.getByRole("button", { name: t.confirm, exact: true }).click();
  await expect(medical).toHaveText("Urgent dentist appointment");
  await dialog.getByRole("button", { name: t.save, exact: true }).click();
  await expect(medical).toHaveCSS("border-left-color", "rgb(213, 0, 0)");
  const call = await page.evaluate(() => (window as any).calls.find((entry: any) => entry.body?.action === "confirm").body);
  expect(call.expectedLegacyVersion).toBe("33333333-3333-3333-3333-333333333333");
  expect(call.scheme.urgency.keywords).toEqual(["urgent", "important", "as soon as possible"]);
});

for (const width of [390, 1280]) test("native automatic colors " + width, async ({ page }) => {
  const locale = width === 390 ? "zh-CN" : "en"; await start(page, width, locale);
  const t = calendarSchemeCopy[locale], auto = locale === "en" ? "Automatic (use color scheme)" : "自动（使用配色方案）";
  await expect(page.locator(".om-calendar-scheme").getByRole("button", { name: t.edit })).toBeEnabled();
  await page.getByRole("button", { name: locale === "en" ? "Add event" : "添加日程", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: locale === "en" ? "Manager" : "管理助手" })).toHaveCount(0);
  const form = page.locator(".om-calendar-event-form");
  const options = form.locator(".om-calendar-event-options > summary");
  await options.click();
  await expect(form.getByRole("radio", { name: auto })).toHaveAttribute("aria-checked", "true");
  await form.getByRole("textbox").first().fill("Local dentist appointment");
  await form.locator('button[type="submit"]').click();
  await selectPhoneDay(page, width, 14);
  const event = calendarEvent(page, width, "Local dentist appointment");
  await expect(event).toHaveCSS("border-left-color", "rgb(213, 0, 0)");
  await event.click(); await options.click(); await form.getByRole("radio", { name: "Blueberry" }).click(); await form.locator('button[type="submit"]').click();
  await expect(event).toHaveCSS("border-left-color", "rgb(63, 81, 181)");
  await event.click(); await options.click(); await form.getByRole("radio", { name: auto }).click(); await form.locator('button[type="submit"]').click();
  await expect(event).toHaveCSS("border-left-color", "rgb(213, 0, 0)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
