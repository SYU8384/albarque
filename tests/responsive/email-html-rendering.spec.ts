import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";
import { sanitizeEmailHtmlBody } from "../../src/lib/email-html-sanitizer";

const css = readFileSync("src/app/globals.css", "utf8");
let script: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {NextIntlClientProvider} from 'next-intl'; import en from './messages/en.json';
import {EmailConversationReader} from './src/components/email/EmailConversationReader';
const message={id:'mail',kind:'inbound',source:'stored',fromLabel:'Sender',fromEmail:'sender@example.com',toEmails:[],subject:'Message',bodyText:window.emailText || '',bodyHtml:window.emailHtml,occurredAt:'2026-10-27T00:00:00Z'};
createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale="en" messages={en}><EmailConversationReader selectedMessageId="mail" items={[]} conversation={{messages:[message]}} hostMetadata={{messageId:'mail',fields:['from','to','date','subject']}}/></NextIntlClientProvider>);
` }, bundle: true, write: false, jsx: "automatic", platform: "browser",
    loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "no-graph", setup(b) {
      b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: "dynamic", namespace: "fixture" }));
      b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export default () => () => null", loader: "js" }));
      b.onLoad({ filter: /\.module\.css$/ }, () => ({ contents: "export default new Proxy({}, { get: (_, key) => String(key) });", loader: "js" }));
    } }],
  });
  script = result.outputFiles[0].text;
});

const shipment = `<html><head><style>.shipment-title{font-size:22px;font-weight:bold;color:#000}.preheader{display:none}</style></head><body style="font-family:Arial">
  <div class="preheader">Preview only</div>
  <table width="100%"><tr><td>
    <div style="margin:0 auto;max-width:535px;text-align:center">
      <img src="https://example.com/logo.png" width="119" alt="Logo">
      <div class="shipment-title">ご自宅へ通常便でお届け</div>
      <div class="address" style="font-size:13px;line-height:18px">
            Example building 205
<span>，</span>
                                      165-0000<span>，</span>
                                      東京都<span>，</span>
                        日本
      </div>
    </div>
  </td></tr></table>
</body></html>`;
const fixtures = [
  { name: "shipment", html: shipment },
  { name: "newsletter", html: '<html><head><style>.hidden{display:none}.card{display:inline-block;width:31%}.title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style></head><body><div class="hidden">Preview only</div><table width="600" style="width:600px"><tr><td><div class="card"><p class="title">Long newsletter title with many words</p></div><div class="card"><p class="title">Second long title with more words</p></div></td></tr></table></body></html>' },
  { name: "reply", html: '<div>Hello 研究者,<br>Line two</div><blockquote>Earlier source<br>Earlier second line</blockquote><pre>code line one\n  code line two</pre>' },
  { name: "wide-content", html: '<div style="white-space:nowrap;width:600px">A deliberately unbroken sender-authored line that must remain accessible inside a narrow reading pane rather than being silently clipped.</div>' },
  { name: "receipt", html: '<html><head><style>body{font-family:Arial;color:#333}td{padding:4px}</style></head><body><table width="100%"><tr><td>商品 / Item</td><td>JPY 1,000</td></tr><tr><td>合計 / Total</td><td>JPY 1,000</td></tr></table></body></html>' },
];
const privateSample = process.env.EMAIL_RENDER_AUDIT_PATH
  ? JSON.parse(gunzipSync(readFileSync(process.env.EMAIL_RENDER_AUDIT_PATH)).toString()) as { index: number; html: string }[] : [];

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"]) {
    for (const fixture of fixtures) {
      test(`${fixture.name} ${theme} at ${width}`, async ({ page }, info) => {
        const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
        await page.setViewportSize({ width, height: 900 });
        // No sender resources are loaded during layout verification.
        await page.route("**/*", route => route.abort());
        await page.setContent(`<html data-theme="${theme}"><head><style>${css}</style></head><body><div class="om-inbox-reading-pane" data-mobile-open="true"><div id="root"></div></div></body></html>`);
        await page.evaluate(html => { (window as unknown as {emailHtml: string}).emailHtml = html; }, sanitizeEmailHtmlBody(fixture.html).html);
        await page.addScriptTag({ content: script });
        const rich = page.locator(".om-email-thread-html");
        await expect(rich).toBeVisible();
        await expect(rich).toHaveCSS("white-space", "normal");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        if (fixture.name === "shipment") {
          await expect(page.getByAltText("Logo")).toHaveCount(1);
          await expect(page.getByText("Preview only")).toBeHidden();
          await expect(page.locator(".shipment-title")).toHaveCSS("font-size", "22px");
          const address = await page.locator(".address").boundingBox();
          expect(address!.height).toBeLessThanOrEqual(width === 390 ? 54 : 24);
          expect((await rich.boundingBox())!.height).toBeLessThan(220);
        }
        if (fixture.name === "wide-content" && width === 390) {
          await expect(rich).toHaveCSS("overflow-x", "auto");
          const reachable = await rich.evaluate(el => { el.scrollLeft = el.scrollWidth; return el.scrollLeft > 0; });
          expect(reachable).toBe(true);
        }
        if (fixture.name === "reply") await expect(page.locator("pre")).toHaveCSS("white-space", "pre");
        expect(errors).toEqual([]);
        await page.screenshot({ path: info.outputPath("email.png"), fullPage: true });
      });
    }
  }
  for (const sample of privateSample) {
    test(`private audit ${sample.index} at ${width}`, async ({ page }, info) => {
      const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
      await page.setViewportSize({ width, height: 1000 });
      await page.route("**/*", route => route.abort());
      await page.setContent(`<html><head><style>${css}</style></head><body><div class="om-inbox-reading-pane" data-mobile-open="true"><div id="root"></div></div></body></html>`);
      await page.evaluate(html => { (window as unknown as {emailHtml: string}).emailHtml = html; }, sanitizeEmailHtmlBody(sample.html).html);
      await page.addScriptTag({ content: script });
      const rich = page.locator(".om-email-thread-html");
      await expect(rich).toBeVisible();
      await expect(rich).toHaveCSS("white-space", "normal");
      const metrics = await rich.evaluate(el => ({ height: el.getBoundingClientRect().height, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, textLength: (el.textContent || '').length, horizontalPageOverflow: document.documentElement.scrollWidth > innerWidth + 1 }));
      await info.attach("layout.json", { body: JSON.stringify(metrics), contentType: "application/json" });
      expect(errors).toEqual([]);
      expect(metrics.horizontalPageOverflow).toBe(false);
      if (metrics.scrollWidth > metrics.clientWidth + 1) {
        // Some sender-authored layouts cannot reflow. Their overflow must be
        // available inside the email, rather than clipped or widening the app.
        await expect(rich).toHaveCSS("overflow-x", "auto");
        expect(await rich.evaluate(el => { el.scrollLeft = el.scrollWidth; return el.scrollLeft > 0; })).toBe(true);
      }
      expect(metrics.textLength).toBeGreaterThan(0);
      await page.screenshot({ path: info.outputPath("email.png"), fullPage: true });
    });
  }
}
for (const width of [390, 1280]) {
  test(`plain text keeps intentional line breaks at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.setContent(`<style>${css}</style><div id="root"></div>`);
    await page.evaluate(() => { (window as unknown as {emailText: string}).emailText = "Hello\n\nSecond paragraph\n  Indented line"; });
    await page.addScriptTag({ content: script });
    await expect(page.locator(".om-email-thread-html")).toHaveCount(0);
    await expect(page.locator(".email-conversation-body")).toContainText("Second paragraph");
    await expect(page.locator(".email-conversation-body")).toHaveCSS("white-space", "pre-wrap");
  });
}