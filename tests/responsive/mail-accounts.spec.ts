import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
let script: string;
const css =
  readFileSync("src/app/globals.css", "utf8") +
  readFileSync("src/components/email/mail-accounts.css", "utf8");
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
import React from "react";import{createRoot}from"react-dom/client";import{NextIntlClientProvider}from"next-intl";import{MailAccountsPanel}from"./src/components/email/MailAccountsPanel";
import en from "./messages/en.json";import zh from "./messages/zh-CN.json";
const accounts=[{id:"11111111-1111-4111-8111-111111111111",email:"research.account.with.long.name@example.com",provider:"gmail",transport:"gmail_api",status:"connected",sync_actions:false,import_since:"2026-09-17T00:00:00Z",last_sync_at:null,last_error:null},{id:"22222222-2222-4222-8222-222222222222",email:"second@example.com",provider:"gmail",transport:"gmail_api",status:"connected",sync_actions:false,import_since:"2026-09-17T00:00:00Z",last_sync_at:null,last_error:null}];window.mailCalls=[];
window.fetch=async(url,options={})=>{window.mailCalls.push({url,method:options.method??"GET",body:options.body});if(options.method==="PATCH"){const id=String(url).split("/").pop();const account=accounts.find(a=>a.id===id);const body=JSON.parse(options.body);if(account&&typeof body.syncActions==="boolean")account.sync_actions=body.syncActions;return Response.json({ok:true});}if(options.method==="POST"){if(window.holdMailSubmit)return new Promise(resolve=>{window.releaseMailSubmit=()=>resolve(Response.json({code:"receiving_auth"},{status:400}));});return Response.json({id:"new-account"});}return Response.json({enabled:true,additionalProviders:true,providers:Object.fromEntries(["gmail","outlook","qq","163","126","yahoo","yahoo_japan","imap"].map(p=>[p,{available:true}])),accounts});};
createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={window.fixtureLocale} messages={window.fixtureLocale==="en"?en:zh}><main style={{padding:16,maxWidth:800,margin:"auto"}}><MailAccountsPanel/></main></NextIntlClientProvider>);
`,
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    loader: { ".css": "empty", ".module.css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  script = result.outputFiles[0].text;
});
for (const width of [390, 1280])
  for (const locale of ["en", "zh-CN"])
    test(`account setup ${locale} at ${width}px`, async ({ page }, info) => {
      const zh = locale.startsWith("zh");
      await page.setViewportSize({ width, height: 844 });
      await page.setContent(
        `<style>${css}body{margin:0}input,select{max-width:100%;box-sizing:border-box}</style><div id="root"></div>`,
      );
      await page.evaluate((value) => {
        (window as unknown as { fixtureLocale: string }).fixtureLocale = value;
      }, locale);
      const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
      await page.addScriptTag({ content: script });
      expect(errors).toEqual([]);
      await expect(
        page.getByText("second@example.com", { exact: true }),
      ).toBeVisible();
      await expect(page.locator(".om-account-details[open]")).toHaveCount(0);
      await page.locator(".om-account-summary").first().click();
      await expect(page.locator(".om-account-details[open]")).toHaveCount(1);
      const checks = page.getByRole("checkbox", { name: zh ? "将已读、未读、归档及移至垃圾箱操作同步到此邮箱" : "Sync read/unread, archive and trash actions to this mailbox", exact: true });
      await expect(checks.first()).not.toBeChecked();
      await checks.first().check();
      await expect(checks.first()).toBeChecked();
      await expect(checks.first()).toBeEnabled();
      const menu = page.getByRole("button", { name: zh ? "second@example.com 的操作" : "Actions for second@example.com", exact: true });
      for (let step = 0; step < 24 && !await menu.evaluate(node => node === document.activeElement); step++) await page.keyboard.press("Tab");
      await expect(menu).toBeFocused(); await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(page.getByRole("menuitem", { name: zh ? "立即同步 / 重试" : "Sync now / Retry", exact: true })).toBeFocused();
      await page.keyboard.press("ArrowDown"); await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await expect(page.locator(".om-account-details").nth(1)).not.toHaveAttribute("open");
      await page.getByRole("button", { name: zh ? "关于自动 AI 辅助" : "About automatic AI assistance", exact: true }).click();
      const help=page.getByRole("dialog", { name: zh ? "关于自动 AI 辅助" : "About automatic AI assistance", exact:true });
      await expect(help).toBeVisible();
      await expect(help).toContainText(zh ? "关闭后停止自动 AI" : "Turning this off stops automatic AI");
      await page.keyboard.press("Escape");
      await expect(help).toHaveCount(0);
      const addAccount = page.getByRole("button", { name: zh ? "添加邮箱" : "Add account", exact: true });
      await addAccount.scrollIntoViewIfNeeded();
      const panelBefore = await page.locator(".om-mail-accounts").boundingBox();
      await addAccount.click();
      const dialog = page.getByRole("dialog", { name: zh ? "添加邮箱" : "Add account", exact: true });
      const closeDialog = dialog.getByRole("button", { name: zh ? "关闭添加邮箱" : "Close add account", exact: true });
      await expect(dialog).toBeVisible();
      await expect(closeDialog).toBeFocused();
      expect(await page.locator(".om-mail-accounts").boundingBox()).toEqual(panelBefore);
      const bounds = await dialog.boundingBox();
      expect(bounds!.width).toBeLessThanOrEqual(560);
      expect(bounds!.x).toBeGreaterThanOrEqual(16);
      await expect(dialog.getByRole("link", { name: zh ? "使用 Google 继续" : "Continue with Google", exact: true })).toHaveAttribute("href", /provider=gmail/);
      await dialog.getByRole("combobox", { name: zh ? "服务商" : "Provider", exact: true }).selectOption("outlook");
      const microsoft = dialog.getByRole("link", { name: zh ? "使用 Microsoft 继续" : "Continue with Microsoft", exact: true });
      await expect(microsoft).toHaveAttribute("href", /provider=outlook/);
      await page.keyboard.press("Shift+Tab");
      for (let step = 0; step < 12; step++) {
        await page.keyboard.press("Tab");
        expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
      }
      for (let step = 0; step < 12; step++) {
        await page.keyboard.press("Shift+Tab");
        expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
      }
      await closeDialog.click();
      await expect(dialog).toHaveCount(0);
      await expect(addAccount).toBeFocused();
      await addAccount.click();
      await expect(dialog.getByRole("combobox", { name: zh ? "服务商" : "Provider", exact: true })).toHaveValue("gmail");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(addAccount).toBeFocused();
      await addAccount.click();
      const provider = page.getByRole("combobox", { name: zh ? "服务商" : "Provider", exact: true });
      await provider.selectOption("yahoo");
      const advanced = page.locator(".om-mail-connect-form details");
      await expect(advanced).not.toHaveAttribute("open");
      await expect(page.getByLabel(zh ? "应用密码" : "App password", { exact: true })).toHaveAttribute("type", "password");
      await expect(page.getByRole("link", { name: /Yahoo Mail/ })).toHaveAttribute("href", "https://login.yahoo.com/account/security");
      const summary = page.getByText(zh ? "高级设置" : "Advanced settings", { exact: true });
      await summary.focus(); await page.keyboard.press("Enter");
      await expect(advanced).toHaveAttribute("open");
      await expect(page.getByLabel(zh ? "IMAP 服务器" : "IMAP server", { exact: true })).toHaveValue("imap.mail.yahoo.com");
      await page.getByLabel(zh ? "应用密码" : "App password", { exact: true }).fill("fixture-password");
      await closeDialog.click();
      await addAccount.click();
      await provider.selectOption("yahoo");
      await expect(page.getByLabel(zh ? "应用密码" : "App password", { exact: true })).toHaveValue("");
      await provider.selectOption("yahoo_japan");
      await expect(page.getByLabel(zh ? "Yahoo! JAPAN 密码" : "Yahoo! JAPAN password", { exact: true })).toHaveValue("");
      await expect(advanced).not.toHaveAttribute("open");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath("yahoo-japan-setup.png"), fullPage: true });
      await page
        .getByRole("combobox", {
          name: zh ? "服务商" : "Provider",
          exact: true,
        })
        .selectOption("imap");
      await expect(
        page.getByLabel(
          zh ? "授权码 / 应用密码" : "Authorization code / app password",
          { exact: true },
        ),
      ).toHaveAttribute("type", "password");
      await expect(
        page.getByLabel(zh ? "IMAP 加密端口" : "IMAP TLS port", {
          exact: true,
        }),
      ).toHaveValue("993");
      await expect(
        page.getByLabel(zh ? "SMTP 加密端口" : "SMTP TLS port", {
          exact: true,
        }),
      ).toHaveValue("465");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.locator(".om-mail-connect-dialog-body").evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
      await page.screenshot({
        path: info.outputPath("account-setup.png"),
        fullPage: true,
      });
      await page
        .getByLabel(zh ? "邮箱地址" : "Email address", { exact: true })
        .fill("test@example.com");
      await page
        .getByLabel(
          zh ? "授权码 / 应用密码" : "Authorization code / app password",
          { exact: true },
        )
        .fill("fake-test-code");
      await page
        .getByLabel(zh ? "IMAP 服务器" : "IMAP server", { exact: true })
        .fill("imap.example.com");
      await page
        .getByLabel(zh ? "SMTP 服务器" : "SMTP server", { exact: true })
        .fill("smtp.example.com");
      await page.evaluate(() => { (window as unknown as { holdMailSubmit: boolean }).holdMailSubmit = true; });
      const connect = page.getByRole("button", { name: zh ? "验证并连接" : "Verify and connect", exact: true });
      await connect.click();
      await expect(closeDialog).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await page.evaluate(() => {
        const fixture = window as unknown as { releaseMailSubmit: () => void; holdMailSubmit: boolean };
        fixture.holdMailSubmit = false;
        fixture.releaseMailSubmit();
      });
      await expect(dialog.getByRole("alert")).toBeVisible();
      await expect(closeDialog).toBeEnabled();
      await expect(dialog.getByLabel(zh ? "邮箱地址" : "Email address", { exact: true })).toHaveValue("test@example.com");
      await connect.click();
      await expect(dialog).toHaveCount(0);
      await expect(addAccount).toBeFocused();
      expect(errors).toEqual([]);
      await expect(
        page.getByLabel(
          zh ? "授权码 / 应用密码" : "Authorization code / app password",
          { exact: true },
        ),
      ).toHaveCount(0);
      const calls = await page.evaluate(
        () =>
          (
            window as unknown as {
              mailCalls: Array<{ method: string; body?: string }>;
            }
          ).mailCalls,
      );
      const post = calls.find((call) => call.method === "POST");
      expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
        provider: "imap",
        email: "test@example.com",
        imapPort: 993,
        smtpPort: 465,
      });
    });
