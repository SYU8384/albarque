import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/globals.css", "utf8") + readFileSync("src/components/email/mail-accounts.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {NextIntlClientProvider} from "next-intl";
    import {MailAccountsPanel} from "./src/components/email/MailAccountsPanel";
    window.fetch=async(url)=>Response.json(String(url).endsWith("/outgoing") ? {
      profiles:[{id:"server",name:"Research relay",hostname:"smtp.example.com",port:587,revision:"1",enabled:true,verified_at:"2026-10-01"}],
      identities:[{id:"sender",display_name:"Research desk",email:"desk@example.com",profile_id:"server",enabled:true,ownership_verified_at:null}]
    } : String(url).endsWith("/senders") ? {
      groups:[{accountId:"backoff",accountEmail:"personal@example.com",senders:[
        {email:"privacy@example.com",displayName:"Privacy",isPrimary:false},
        {email:"support@example.com",displayName:"Support",isPrimary:false}
      ]}]
    } : {pending:false});
    const base={provider:"126",transport:"imap_smtp",sync_actions:false,import_since:"2026-10-01T00:00:00Z",last_sync_at:"2026-10-30T12:00:00Z",retry_at:null,last_error:null,generation:1};
    const state={accounts:[{...base,id:"needs-login",email:"research.account@example.com",status:"reauth_required"},{...base,id:"backoff",provider:"gmail",transport:"gmail_api",email:"personal@example.com",status:"connected",last_error:"failure",retry_at:"2099-11-01T00:00:00Z"}],primaryAccountId:null,loaded:true,savePrimaryAccount:async()=>{},providers:{"126":{available:true}},enabled:true,additional:true,independentSmtp:true,error:false,refresh:async()=>{}};
    createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale={document.documentElement.lang} messages={{}}><MailAccountsPanel accountState={state}/></NextIntlClientProvider>);
  ` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "styles", setup(b) { b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })); } }] });
  script = result.outputFiles[0].text;
});
const fixtures = [
  { locale: "en", headings: ["Email accounts", "Outgoing servers (SMTP)", "Sending identities"], reconnect: "Reconnect account", retry: "Retry after", sync: "Sync this account", confirm: "Confirm address" },
  { locale: "ja", headings: ["メールアカウント", "送信サーバー（SMTP）", "差出人"], reconnect: "アカウントを再接続", retry: "再試行可能な時刻", sync: "このアカウントを同期", confirm: "アドレスを確認" },
  { locale: "zh-CN", headings: ["邮箱账户", "发件服务器（SMTP）", "发件身份"], reconnect: "重新连接邮箱", retry: "可重试时间", sync: "同步此邮箱", confirm: "确认地址" },
];
for (const fixture of fixtures) {
  for (const { width, theme } of [{ width: 390, theme: "light" }, { width: 1280, theme: "dark" }]) {
    test(fixture.locale + " email connectors at " + width + "px in " + theme, async ({ page }, info) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.setContent('<style>' + css + 'html, body { height: auto; overflow: visible; }</style><main style="max-width:900px;margin:auto;padding:12px"><div id="root"></div></main>');
      await page.evaluate(({ locale, theme }) => {
        document.documentElement.lang = locale;
        document.documentElement.dataset.theme = theme;
      }, { locale: fixture.locale, theme });
      await page.addScriptTag({ content: script });
      for (const name of fixture.headings) await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: fixture.reconnect, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: fixture.confirm, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: fixture.sync, exact: true })).toBeDisabled();
      await expect(page.getByText(fixture.retry, { exact: true })).toBeHidden();
      await page.screenshot({ path: info.outputPath("email-connectors-closed.png"), fullPage: true });
      const summary = page.locator("summary").filter({ hasText: "personal@example.com" });
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText(fixture.retry, { exact: true })).toBeVisible();
      const importSummary = page.locator(".om-account-details[open] .om-account-history-summary");
      await expect(importSummary).toBeVisible();
      await page.screenshot({ path: info.outputPath("email-connectors-expanded.png"), fullPage: true });
      await importSummary.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".om-account-details[open] input[type=date]")).toBeVisible();
      await summary.focus();
      await page.keyboard.press("Space");
      await expect(page.getByText(fixture.retry, { exact: true })).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const servers = page.getByRole("region", { name: fixture.headings[1], exact: true });
      await servers.locator("header button").click();
      const form = servers.locator("form");
      const provider = form.locator("select").first();
      await expect(provider).toHaveValue("custom");
      const profileName = form.locator('input[name="name"]');
      const hostname = form.locator('input[name="hostname"]');
      await expect(profileName).toBeFocused();
      await expect(hostname).toBeVisible();
      const layout = await profileName.evaluate(input => {
        const field = input.getBoundingClientRect();
        const label = input.closest("label")!;
        const bounds = label.getBoundingClientRect();
        return {
          stacked: getComputedStyle(label).display === "grid" && field.top > bounds.top,
          aligned: Math.abs(field.width - bounds.width) < 1,
          themed: parseFloat(getComputedStyle(input).borderRadius) > 0,
        };
      });
      expect(layout).toEqual({ stacked: true, aligned: true, themed: true });
      await provider.selectOption("resend");
      await expect(hostname).toBeHidden();
      await expect(form.locator('input[type="password"]')).toBeVisible();
      await form.locator("summary").focus();
      await page.keyboard.press("Enter");
      await expect(hostname).toBeVisible();
      await expect(hostname).toHaveValue("smtp.resend.com");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await form.locator('.om-actions-row button[type="button"]').click();
      await expect(servers.locator("header button")).toBeFocused();
      const identities = page.getByRole("region", { name: fixture.headings[2], exact: true });
      await identities.locator("header .om-button-quiet").click();
      const privacy = identities.locator(".om-smtp-alias-row").filter({ hasText: "privacy@example.com" });
      const support = identities.locator(".om-smtp-alias-row").filter({ hasText: "support@example.com" });
      const trigger = privacy.locator(":scope > button");
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      const identity = privacy.locator("form");
      await expect(identity.locator('input[name="email"]')).toHaveValue("privacy@example.com");
      await expect(identity.locator('input[name="displayName"]')).toBeFocused();
      await expect(support.locator("form")).toHaveCount(0);
      await expect(identity.locator('input[name="replyTo"]')).toBeHidden();
      const columns = await identity.locator(".om-smtp-identity-fields").evaluate(fields =>
        getComputedStyle(fields).gridTemplateColumns.split(" ").length);
      expect(columns).toBe(width < 600 ? 1 : 2);
      await identity.locator('select[name="profileId"]').selectOption("server");
      await identity.screenshot({ path: info.outputPath("smtp-sending-identity.png"), animations: "disabled" });
      await identity.locator("summary").focus();
      await page.keyboard.press("Enter");
      await expect(identity.locator('input[name="replyTo"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await identity.locator('.om-actions-row button[type="button"]').click();
      await expect(trigger).toBeFocused();
      const confirm = identities.getByRole("button", { name: fixture.confirm, exact: true });
      await confirm.click();
      const confirmation = identities.locator('form:has(input[name="code"])');
      const code = confirmation.locator('input[name="code"]');
      await expect(code).toBeFocused();
      await expect(confirm).toBeHidden();
      expect(await confirmation.evaluate(form => {
        const summary = form.closest(".om-smtp-row")?.querySelector(".om-smtp-summary");
        return Boolean(summary && form.getBoundingClientRect().top >= summary.getBoundingClientRect().bottom);
      })).toBe(true);
      const codeSent: Record<string, string> = {
        en: "Check the sender inbox for the confirmation code.",
        ja: "差出人アドレスの受信箱で確認コードをご確認ください。",
        "zh-CN": "请查看发件地址的收件箱以获取确认码。",
      };
      await expect(confirmation.getByRole("status")).toHaveText(codeSent[fixture.locale]);
      await confirmation.locator('.om-actions-row button[type="button"]').click();
      await expect(confirm).toBeFocused();
      await page.getByRole("button", { name: fixture.reconnect, exact: true }).click();
      await expect(page.locator('input[type="email"]')).toHaveValue("research.account@example.com");
      expect(errors).toEqual([]);
    });
  }
}
