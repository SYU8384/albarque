import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

let script: string;
let css: string;

test.setTimeout(60_000);

test.beforeAll(async () => {
  const result = await build({
    entryPoints: ["tests/responsive/first-run-owed.fixture.tsx"],
    bundle: true,
    write: false,
    outdir: "out",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{
      name: "first-run-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^next-intl$|^next\/link$/ }, args => ({ path: args.path, namespace: "first-run-fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "first-run-fixture" }, args => ({
          contents: args.path === "next-intl"
            ? `export function useLocale(){return new URLSearchParams(window.location.search).get("locale")||"en";}`
            : `import React from "react"; export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
          loader: "tsx",
          resolveDir: process.cwd(),
        }));
      },
    }],
  });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css = readFileSync("src/app/globals.css", "utf8") + (result.outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "");
});

for (const width of [390, 1280]) {
  for (const locale of ["en", "ja", "zh-CN"]) {
    for (const status of ["syncing", "ready", "reading", "failed", "empty"]) {
      test(`First-run what you owe ${width} ${locale} ${status}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.setViewportSize({ width, height: 900 });
        await page.route("http://first-run.localhost/**", route => route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script>${script.replace(/<\/script/g, "<\/script")}</script></body></html>`,
        }));
        await page.goto(`http://first-run.localhost/?locale=${locale}&status=${status}`);
        const card = page.getByRole("region");
        await expect(card).toBeVisible();
        // No horizontal overflow, whatever the language or the length of a request.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        if (status === "ready" || status === "reading") await expect(card.getByRole("listitem")).toHaveCount(5);
        // Every control is a comfortable touch target.
        for (const control of await card.locator("a, button").all()) {
          const box = await control.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(43);
        }
        expect(errors).toEqual([]);
      });
    }
  }
}
