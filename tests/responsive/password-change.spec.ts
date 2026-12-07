import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

declare global {
  interface Window {
    fixtureChangePassword: (input: { currentPassword: string; newPassword: string }) => Promise<void>;
    fixtureCalls: Array<{ currentPassword: string; newPassword: string }>;
    fixtureFailure: string;
    fixtureLocale: string;
    fixtureMessages: Record<string, unknown>;
  }
}

let bundle: string, componentCss: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { NextIntlClientProvider } from "next-intl";
        import { AuthSessionContext } from "./src/components/auth/auth-session-context";
        import { ToastProvider } from "./src/components/primitives/Toast";
        import { PasswordChangeForm } from "./src/components/settings/PasswordChangeForm";
        createRoot(document.getElementById("root")!).render(
          <NextIntlClientProvider locale={window.fixtureLocale} messages={window.fixtureMessages}>
            <AuthSessionContext.Provider value={{ changePassword: window.fixtureChangePassword }}>
              <ToastProvider>
                <main style={{ maxWidth: 560, margin: "0 auto" }}><PasswordChangeForm /></main>
              </ToastProvider>
            </AuthSessionContext.Provider>
          </NextIntlClientProvider>
        );
      `,
      loader: "tsx",
      resolveDir: process.cwd()
    },
    bundle: true,
    write: false,
    outdir: "out",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }
  });
  bundle = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  componentCss = result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});

const copy = {
  en: {
    update: "Update password",
    mismatch: "New passwords do not match.",
    incorrect: "Current password is incorrect. Try again.",
    success: "Password updated."
  },
  "zh-CN": {
    update: "更新密码",
    mismatch: "两次输入的新密码不一致。",
    incorrect: "当前密码不正确，请重试。",
    success: "密码已更新。"
  },
  ja: {
    update: "パスワードを更新",
    mismatch: "新しいパスワードが一致しません。",
    incorrect: "現在のパスワードが正しくありません。もう一度お試しください。",
    success: "パスワードを更新しました。"
  }
} as const;

for (const width of [320, 390, 768, 1280]) {
  for (const locale of ["en", "zh-CN", "ja"] as const) {
    test(`Password change ${width}px ${locale}`, async ({ page }) => {
      const theme = width === 390 ? "dark" : "light";
      await page.setViewportSize({ width, height: 900 });
      const css = readFileSync("src/app/globals.css", "utf8") + componentCss;
      await page.setContent(`<html data-theme="${theme}"><head><style>${css}</style></head><body style="margin:0;padding:12px"><div id="root"></div></body></html>`);
      await page.evaluate(({ locale, messages }) => {
        window.fixtureLocale = locale;
        window.fixtureMessages = messages;
        window.fixtureFailure = "";
        window.fixtureCalls = [];
        window.fixtureChangePassword = async (input) => {
          window.fixtureCalls.push(input);
          if (window.fixtureFailure) {
            throw Object.assign(new Error("Fixture Auth rejection"), { code: window.fixtureFailure, status: 400 });
          }
        };
      }, { locale, messages: JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as Record<string, unknown> });
      await page.addScriptTag({ content: bundle });

      const action = page.getByRole("button", { name: copy[locale].update });
      await expect(action).toBeDisabled();
      await page.locator("#account-current-password").fill("current-password");
      await page.locator("#account-new-password").fill("new-password");
      await page.locator("#account-confirm-password").fill("different-password");
      await action.click();
      await expect(page.getByRole("alert")).toHaveText(copy[locale].mismatch);

      await page.locator("#account-confirm-password").fill("new-password");
      await page.evaluate(() => { window.fixtureFailure = "current_password_invalid"; });
      await action.click();
      await expect(page.getByRole("alert")).toHaveText(copy[locale].incorrect);
      await expect(page.locator("#account-current-password")).toHaveValue("current-password");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.evaluate(() => { window.fixtureFailure = ""; });
      await action.focus();
      await action.press("Enter");
      await expect(page.getByRole("status")).toContainText(copy[locale].success);
      await expect(page.locator("#account-current-password")).toHaveValue("");
      await expect(page.locator("#account-new-password")).toHaveValue("");
      await expect(page.locator("#account-confirm-password")).toHaveValue("");
      expect(await page.evaluate(() => window.fixtureCalls.length)).toBe(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
