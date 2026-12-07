import { build } from "esbuild";
import { expect, test } from "@playwright/test";
import ja from "../../messages/ja.json";
import zh from "../../messages/zh-CN.json";

test("switches from Simplified Chinese to Japanese and persists the selection", async ({ page }) => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {NextIntlClientProvider} from "next-intl";
        import {PreferencesProvider} from "./src/lib/hooks/usePreferences";
        import LanguageSettings from "./src/app/[locale]/(app)/settings/language/page";
        import zh from "./messages/zh-CN.json";
        import ja from "./messages/ja.json";
        const locale = document.cookie.includes("NEXT_LOCALE=ja") ? "ja" : "zh-CN";
        createRoot(document.getElementById("root")).render(
          <NextIntlClientProvider locale={locale} messages={locale === "ja" ? ja : zh}>
            <PreferencesProvider><LanguageSettings/></PreferencesProvider>
          </NextIntlClientProvider>
        );
      `,
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "workspace-settings-fixture",
      setup(builder) {
        builder.onResolve({ filter: /ManagerWorkspaceProvider$/ }, () => ({ path: "workspace", namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: 'export const useManagerWorkspace = () => ({ patchWorkspaceSettings: async value => sessionStorage.setItem("workspace-settings", JSON.stringify(value)) });',
        }));
      },
    }],
  });
  const script = result.outputFiles[0].text;
  await page.route("https://locale-settings.test/**", route => route.fulfill(
    route.request().url().endsWith("/fixture.js")
      ? { contentType: "text/javascript", body: script }
      : { contentType: "text/html", body: '<div id="root"></div><script src="/fixture.js"></script>' },
  ));
  await page.goto("https://locale-settings.test/");
  await expect(page.getByRole("heading", { name: zh.settings.language.title })).toBeVisible();
  await page.getByRole("radio", { name: "日本語", exact: true }).click();
  await expect(page.getByRole("heading", { name: ja.settings.language.title })).toBeVisible();
  await expect(page.getByRole("radio", { name: "日本語", exact: true })).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("workspace-settings")!))).toEqual({ localePreference: "ja" });
  expect((await page.context().cookies()).find(cookie => cookie.name === "NEXT_LOCALE")?.value).toBe("ja");
  await page.reload();
  await expect(page.getByRole("heading", { name: ja.settings.language.title })).toBeVisible();
});
