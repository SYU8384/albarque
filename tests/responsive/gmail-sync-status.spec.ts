import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";

const css = readFileSync("src/app/globals.css", "utf8");
const script = buildSync({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { GmailSyncStatus } from "./src/components/manager-workspace/GmailSyncStatus";
function Fixture() {
  const [status, setStatus] = useState("delayed");
  const [busy, setBusy] = useState(false);
  window.updateSyncStatus = setStatus;
  return <><div className="om-main-header om-inbox-page-header">
    <div><h1 className="om-main-header-eyebrow om-main-header-single-title">Inbox</h1></div>
    <div className="om-main-header-spacer" />
    <div className="om-main-header-actions">
      <button className="om-page-help-trigger" aria-label="Inbox help">?</button>
      {["Compose", "Drafts", "Sent"].map(label => <button key={label} className="om-button om-button-secondary om-inbox-quick-action" aria-label={label}><svg width="14" height="14" />{label}</button>)}
      <GmailSyncStatus status={status} lastSuccessfulSyncLabel="September 13, 2026, 01:46" busy={busy} connected onSync={() => setBusy(true)} />
    </div>
  </div><main><button>First email</button></main></>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
` }, bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"',} }).outputFiles[0].text;

test.use({ hasTouch: true });
for (const width of [320, 393, 768, 1280]) {
  test(`Gmail details overlay emails without growing the toolbar at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 851 });
    await page.setContent(`<style>${css}</style><div id="root"></div>`);
    await page.addScriptTag({ content: script });
    const trigger = page.getByRole("button", { name: /Gmail sync status:/ });
    const header = page.locator(".om-inbox-page-header");
    const email = page.getByRole("button", { name: "First email" });
    await expect(trigger).toBeVisible();
    const headerBefore = await header.boundingBox();
    const emailBefore = await email.boundingBox();
    const triggerBox = await trigger.boundingBox();
    const sentBox = await page.getByRole("button", { name: "Sent", exact: true }).boundingBox();
    expect(triggerBox!.y).toBe(sentBox!.y);
    expect(triggerBox!.height).toBe(sentBox!.height);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await trigger.tap();
    const dialog = page.getByRole("dialog", { name: "Gmail sync details" });
    await expect(dialog).toBeFocused();
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect((await header.boundingBox())!.height).toBe(headerBefore!.height);
    expect((await email.boundingBox())!.y).toBe(emailBefore!.y);
    await page.screenshot({ path: info.outputPath("gmail-sync-open.png"), fullPage: true });
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Sync now" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Syncing Gmail…" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.evaluate(() => (window as unknown as { updateSyncStatus: (status: string) => void }).updateSyncStatus("retrying"));
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(width - 5, 800);
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
