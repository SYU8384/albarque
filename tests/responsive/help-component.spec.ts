import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/email/mail-accounts.css", "utf8");
const script = build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { NextIntlClientProvider } from "next-intl";
    import { PageHelp } from "./src/components/primitives/PageHelp";
    import { MailboxHelp } from "./src/components/email/AccountHelp";
    import en from "./messages/en.json";
    import zh from "./messages/zh-CN.json";
    import ja from "./messages/ja.json";
    function App() {
      const [path, setPath] = React.useState("/ja/manager?view=chat");
      return <NextIntlClientProvider locale={window.helpLocale} messages={{en, ja, "zh-CN":zh}[window.helpLocale]}>
        <div className="om-main-header" style={{margin:16}}><h1>Manager</h1><div className="om-main-header-spacer"/><PageHelp pathname={path}/></div>
        <div style={{padding:16}}><select aria-label="Page" value={path} onChange={e=>setPath(e.target.value)}>
          <option value="/ja/manager?view=chat">Manager</option><option value="/zh-CN/knowledge/">Knowledge</option><option value="/settings/appearance">Appearance</option>
        </select><button style={{marginLeft:16}}>Outside</button></div>
        <div style={{position:"fixed",bottom:20,right:20}}><MailboxHelp topic="gmailSync"/></div>
      </NextIntlClientProvider>;
    }
    createRoot(document.getElementById("root")).render(<App/>);
  ` }, bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "navigation-fixture", setup(build) {
    build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
    build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export function usePathname(){return "/manager";}' }));
  } }],
}).then(result => result.outputFiles[0].text);

test.use({ hasTouch: true });
for (const locale of ["en", "zh-CN", "ja"]) for (const width of [390, 1280]) for (const theme of ["light", "dark"]) {
  test(`${locale} ${width}px ${theme} help stays readable and dismisses`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 800 });
    await page.setContent(`<html data-theme="${theme}"><head><style>${css}</style></head><body><div id="root"></div></body></html>`);
    await page.evaluate(value => { Object.assign(window, { helpLocale: value }); }, locale);
    await page.addScriptTag({ content: await script });
    const headerHelp = page.locator(".om-main-header .om-page-help-trigger");
    if (width === 390) await headerHelp.tap(); else await headerHelp.click();
    const panel = page.getByRole("dialog");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await page.getByLabel("Page").selectOption("/zh-CN/knowledge/");
    await headerHelp.click();
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    let bounds = await panel.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(800);
    await page.screenshot({ path: info.outputPath("knowledge-help.png") });
    await page.getByRole("button", { name: "Outside", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await page.getByLabel("Page").selectOption("/settings/appearance");
    await expect(headerHelp).toHaveCount(0);
    const fieldHelp = page.locator(".om-account-help button");
    if (width === 390) await fieldHelp.tap(); else await fieldHelp.click();
    await expect(panel).toBeVisible();
    bounds = await panel.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(800);
    await page.screenshot({ path: info.outputPath("gmail-help.png") });
    await fieldHelp.click();
    await expect(panel).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
  });
}
