import { fromPickerCss, fromPickerPlugin } from "./from-picker-fixture";
import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const moduleCss = readFileSync("src/components/manager-workspace/inbox/mailbox-panel.module.css", "utf8");
let css = readFileSync("src/app/globals.css", "utf8") + moduleCss + readFileSync("src/components/email/email-send-safety.css", "utf8");
css += fromPickerCss;
let script: string;
test.beforeAll(async () => {
  const result = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from "react";import {createRoot} from "react-dom/client";import {NextIntlClientProvider} from "next-intl";
    import {StandaloneMailboxPanel} from "./src/components/manager-workspace/inbox/mailbox-panel";
    import {EmailSendSafetyProvider} from "./src/components/email/EmailSendSafetyProvider";
    import {ToastProvider} from "./src/components/primitives/Toast";
    import en from "./messages/en.json";
    createRoot(document.getElementById("root")).render(<NextIntlClientProvider locale="en" messages={{common:en.common,emailSend:en.emailSend}}><ToastProvider><EmailSendSafetyProvider userId="owner"><StandaloneMailboxPanel initialMode="compose" selectedAccountIds={["work"]} onClose={()=>{}} onDraftSaved={()=>{}}/></EmailSendSafetyProvider></ToastProvider></NextIntlClientProvider>);
  ` }, bundle: true, write: false, platform: "browser", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [fromPickerPlugin, { name: "fixture", setup(b) {
    b.onLoad({ filter: /\.css$/ }, args => ({ contents: args.path.endsWith(".module.css") ? `export default ${JSON.stringify(Object.fromEntries([...moduleCss.matchAll(/\.([A-Za-z][\w-]*)/g)].map(match => [match[1], match[1]])))}` : "", loader: "js" }));
    b.onLoad({ filter: /ManagerWorkspaceProvider\.tsx$/ }, () => ({ contents: 'export const useManagerWorkspace=()=>({userId:"owner",workspace:{emailDraftingPreferences:{closingPhrase:"Best,",signatureName:"Fixture"}}});', loader: "js" }));
    b.onLoad({ filter: /ApprovalInbox\.tsx$/ }, () => ({ contents: "export const ApprovalInbox=()=>null;", loader: "js" }));
  } }] });
  script = result.outputFiles[0].text;
});

test("autosave survives offline edits and a page reload, at compact width", async ({ page }, info) => {
  const fixture = await setup(page);
  await write(page);
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  fixture.offline = true;
  await page.getByLabel("Message", { exact: true }).fill("Keep this text even while offline.");
  await expect(page.getByText(/Save failed; your edits are retained/)).toBeVisible();
  await fixture.open();
  await page.getByRole("button", { name: "Restore previous draft" }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Keep this text even while offline.");
  fixture.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  expect([...fixture.drafts.values()][0].suggestedReply).toBe("Keep this text even while offline.");
  expect(fixture.sends).toBe(0);
  await page.screenshot({ path: info.outputPath("recovered-draft.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
test("the cancellation action restores editing without a second send", async ({ page }, info) => {
  const fixture = await setup(page);
  await write(page);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // An immediate send offers Undo in a notice for its 10-second window. At phone
  // width the full-height composer collapses the notification dock to a summary.
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  const cancel = page.getByRole("button", { name: "Undo", exact: true });
  await expect(cancel).toBeVisible();
  expect(fixture.sends).toBe(1);
  await page.screenshot({ path: info.outputPath("cancel-window.png"), fullPage: true });
  await cancel.click();
  await expect(page.getByText("Send undone. Your draft is saved.")).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Reviewed message.");
  expect(fixture.job?.state).toBe("cancelled");
  expect(fixture.sends).toBe(1);
});
test("scheduled mail stays in Drafts and exposes cancellation", async ({ page }) => {
  const fixture = await setup(page);
  await write(page);
  const options = page.getByRole("button", { name: "Schedule send options" });
  const time = page.getByLabel("Scheduled send time");
  await expect(time).toBeHidden();
  await options.click();
  await expect(time).toBeFocused();
  await time.press("Escape");
  await expect(time).toBeHidden();
  await expect(options).toBeFocused();
  await options.click();
  await page.getByLabel("Scheduled send time").fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Schedule send", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Drafts", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Cancel send/ })).toBeVisible();
  expect(Date.parse(fixture.job.sendAt)).toBeGreaterThan(Date.now() + 86400000);
  expect(fixture.job.state).toBe("pending");
  await fixture.open();
  await expect(page.getByRole("button", { name: /^Cancel send/ })).toBeVisible();
  await page.getByRole("button", { name: /^Cancel send/ }).click();
  expect(fixture.job.state).toBe("cancelled");
});

test("polls only while a send is pending or processing", async ({ page }) => {
  await page.clock.install();
  const fixture = await setup(page);
  await expect(page.getByRole("button", { name: "Schedule send options" })).toBeVisible();
  const initialReads = fixture.queueReads;
  await page.clock.runFor(20_000);
  expect(fixture.queueReads).toBe(initialReads);

  fixture.job = {
    id: "queued", draftId: "draft", subject: "Scheduled message", state: "pending",
    sendAt: new Date(Date.now() + 120_000).toISOString(),
    undoUntil: new Date(Date.now() + 10_000).toISOString(), completedAt: null,
  };
  await page.evaluate(send => {
    window.dispatchEvent(new CustomEvent("om-email-send-queued", { detail: { ownerId: "owner", send } }));
  }, fixture.job);
  await expect(page.getByRole("button", { name: "Cancel send: Scheduled message" })).toBeVisible();
  await page.clock.runFor(6_000);
  await expect.poll(() => fixture.queueReads).toBe(initialReads + 1);

  fixture.job.state = "claimed";
  await page.clock.runFor(5_000);
  await expect(page.getByText(/Email queued or sending/)).toBeVisible();
  fixture.job.state = "unknown";
  await page.clock.runFor(5_000);
  await expect(page.getByText(/Send result pending confirmation/)).toBeVisible();
  const settledReads = fixture.queueReads;
  await page.clock.runFor(20_000);
  expect(fixture.queueReads).toBe(settledReads);

  await page.getByRole("button", { name: "Refresh send status" }).click();
  await expect.poll(() => fixture.queueReads).toBe(settledReads + 1);
});

test("formats, previews and reopens a saved draft", async ({ page }, info) => {
  const fixture = await setup(page);
  await write(page);
  const editor = page.getByLabel("Message", { exact: true });
  await editor.fill("Review this");
  await editor.press("Control+A");
  await page.getByRole("button", { name: "Bold", exact: true }).click();
  await expect(editor).toHaveValue("**Review this**");
  await editor.fill("**Review this**\n\nNext steps");
  await editor.press("End");
  await page.getByRole("button", { name: "Bulleted list" }).click();
  await expect(editor).toHaveValue("**Review this**\n\n- Next steps");
  await editor.evaluate(el => {
    const input = el as HTMLTextAreaElement;
    input.setSelectionRange(input.value.indexOf("Next steps"), input.value.length);
  });
  await page.getByRole("button", { name: "Italic", exact: true }).click();
  await expect(editor).toHaveValue("**Review this**\n\n- _Next steps_");
  await editor.fill("**Review this**\n\n- _Next steps_\n\nFollow up");
  await editor.press("End");
  await page.getByRole("button", { name: "Numbered list" }).click();
  await expect(editor).toHaveValue("**Review this**\n\n- _Next steps_\n\n1. Follow up");
  await editor.fill("**Review this**\n\n- _Next steps_\n\n1. Follow up\n\nDetails");
  await editor.press("End");
  await editor.press("Shift+Home");
  await page.getByRole("button", { name: "Insert link" }).click();
  await page.getByLabel("Link URL").fill("https://example.com/details");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(editor).toHaveValue(/https:\/\/example.com\/details/);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.getByRole("region", { name: "Preview" });
  await expect(preview.locator("strong")).toHaveText("Review this");
  await expect(preview.locator("ul li em")).toHaveText("Next steps");
  await expect(preview.locator("ol li")).toHaveText("Follow up");
  await expect(preview.getByRole("link", { name: "Details", exact: true })).toHaveAttribute("href", "https://example.com/details");
  await expect(page.getByText("Draft saved", { exact: true })).toBeVisible();
  expect([...fixture.drafts.values()][0].suggestedReply).toContain("- _Next steps_");
  await page.getByRole("dialog", { name: "Mail compose and mailbox" }).screenshot({ path: info.outputPath("formatted-composer.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Drafts", exact: true }).click();
  await page.getByRole("button", { name: /Safety check.*Not sent/ }).click();
  await expect(editor).toHaveValue(/\*\*Review this\*\*/);
  expect(fixture.sends).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function write(page: import("@playwright/test").Page) {
  await page.getByRole("button",{name:/^From /}).click();await page.getByRole("dialog",{name:"Choose a sender"}).getByRole("button",{name:/work@example.com/}).click();
  await page.getByRole("combobox", { name: "To", exact: true }).fill("fixture@example.com");
  await page.keyboard.press("Enter");
  await page.getByLabel("Subject", { exact: true }).fill("Safety check");
  await page.getByLabel("Message", { exact: true }).fill("Reviewed message.");
}
async function setup(page: import("@playwright/test").Page) {
  const fixture = { offline: false, sends: 0, queueReads: 0, job: null as any, drafts: new Map<string, any>(), open: async () => {
    await page.goto("https://mail-safety.test/"); await page.addScriptTag({ content: script });
  } };
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route("https://mail-safety.test/**", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<style>${css}</style><div id="root"></div>` });
    if (url.pathname === "/api/email/accounts") return json({ enabled: true, accounts: [{ id: "work", provider: "gmail", email: "work@example.com", status: "connected" }] });
    if (url.pathname === "/api/email/compose-context") return json({ signature: { closingPhrase: "Best,", signatureName: "Fixture" }, recipients: [] });
    if (url.pathname === "/api/email/send-queue") {
      fixture.queueReads++;
      const sends = ["pending", "claimed", "unknown"].includes(fixture.job?.state) ? [fixture.job] : [];
      return json({ enabled: true, sends });
    }
    if (url.pathname.startsWith("/api/email/send-queue/")) {
      if (method === "DELETE") fixture.job.state = "cancelled";
      return json({ send: fixture.job });
    }
    if (fixture.offline) return route.abort();
    const id = url.pathname.split("/")[4];
    if (url.pathname.endsWith("/send")) {
      fixture.sends++;
      const body = req.postDataJSON() ?? {};
      fixture.job = { id: "20000000-0000-4000-8000-000000000001", draftId: id, sendAt: body.scheduledAt ?? new Date(Date.now() + 10000).toISOString(), undoUntil: new Date(Date.now() + 10000).toISOString(), state: "pending", completedAt: null };
      return json({ queuedSend: fixture.job, ownerId: "owner" }, 202);
    }
    if (method === "POST" || method === "PATCH") {
      const body = req.postDataJSON(), draftId = id ?? body.clientDraftId;
      const previous = fixture.drafts.get(draftId);
      const row = { ...previous, ...body, id: draftId, ownerId: "owner", state: "draft", subject: body.subject ?? previous?.subject, suggestedReply: body.suggestedReply ?? body.body, toEmail: body.toEmails?.[0] ?? previous?.toEmail, attachments: [], updatedAt: new Date().toISOString() };
      fixture.drafts.set(draftId, row); return json({ draft: row });
    }
    if (id) return json({ draft: fixture.drafts.get(id) });
    return json({ drafts: [...fixture.drafts.values()] });
  });
  await fixture.open();
  return fixture;
}
