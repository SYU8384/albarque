import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";

test("keeps Manager settings usable at phone and desktop widths", async ({ page }) => {
  const css = await readFile("src/app/globals.css", "utf8");
  const fixture = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { NextIntlClientProvider } from "next-intl";
        import SettingsLayout from "./src/app/[locale]/(app)/settings/layout";
        import ManagerSettings from "./src/app/[locale]/(app)/settings/manager/page";
        import messages from "./messages/en.json";
        function Fixture() {
          return <NextIntlClientProvider locale="en" messages={messages}>
            <SettingsLayout><ManagerSettings /></SettingsLayout>
          </NextIntlClientProvider>;
        }
        createRoot(document.getElementById("root")).render(<Fixture />);
      `
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "manager-settings-fixture",
      setup(builder) {
        const mocks: Record<string, string> = {
          "next/navigation": 'export const usePathname = () => "/settings/manager"; export const useRouter = () => ({push: path => { window.location.href = path; }});',
          "next/link": 'import React from "react"; export default function Link(props) { return React.createElement("a", props); }',
          "@/components/primitives/PageHelp": "export const PageHelp = () => null;",
          "@/components/manager-workspace/ManagerWorkspaceProvider": `
            import { useState } from "react";
            export function useManagerWorkspace() {
              const [startupDestination, setStart] = useState("inbox");
              return {
                workspace: { startupDestination },
                bootstrapAnswers: { agentName: "Mina", voicePreset: "calm_operator", voiceInstructions: "" },
                updateAgentPersonalization: () => {},
                patchWorkspaceSettings: async value => setStart(value.startupDestination),
                showIntroduction: () => {}
              };
            }
          `
        };
        builder.onResolve({ filter: /next\/|@\/components\// }, args => {
          if (args.path in mocks) {
            return { path: args.path, namespace: "fixture", pluginData: { resolveDir: args.resolveDir } };
          }
        });
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({
          contents: mocks[args.path], resolveDir: args.pluginData.resolveDir
        }));
      }
    }]
  });

  await page.route("https://manager-settings.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: fixture.outputFiles[0].text });
    if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: css });
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>' });
  });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("https://manager-settings.test/settings/manager");
    const startPage = page.getByRole("combobox", { name: "Open to" });
    await expect(startPage).toHaveValue("inbox");
    await startPage.selectOption({ label: "Activity history" });
    await expect(startPage).toHaveValue("briefing");
    await expect(page.getByRole("status")).toHaveText("Start page saved.");
    if (width === 390) {
      await expect(page.getByRole("combobox", { name: "Settings" })).toBeVisible();
    } else {
      await expect(page.getByRole("link", { name: "Manager" })).toHaveAttribute("aria-current", "page");
    }

    await expect(page.getByText("Setup and recovery", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Replay interactive tour" })).toBeVisible();
    expect(await page.locator(".om-settings-layout").evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
