import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const css = readFileSync("src/app/globals.css", "utf8");
let script: string;

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { ActionMenu } from "./src/components/manager-workspace/inbox/action-menu";
        const root = document.getElementById("root");
        const items = ["Details", "Spam", "Trash"].map(label => ({
          key: label,
          label,
          className: "om-button om-email-card-action",
          onSelect: () => { window.selectedAction = label; },
        }));
        createRoot(root).render(
          <div className="om-inbox-reading-pane" style={{ marginLeft: 300, width: Number(root.dataset.width), height: 500 }}>
            <article className="email-draft-card om-email-reading-pane-card">
              <div className="email-draft-head"><strong>Details of your event application</strong></div>
              <details className="om-message-envelope"><summary><strong>icc-events</strong><span>Oct 14, 2:07 PM</span></summary></details>
              <div className="om-email-reader-toolbar">
                <div className="email-action-items">
                  <div className="om-conversation-status" data-priority="low">
                    <div className="om-conversation-status-line">
                      <strong>Needs attention</strong><small className="om-conversation-status-priority">Low priority</small>
                      <span>Due Oct 26</span><span>Hollin</span>
                    </div>
                    <p>No response yet. Consider following up.</p>
                  </div>
                </div>
                <div className="om-email-card-actions om-email-reader-actions">
                  <button className="om-button om-email-card-action">Adjust status</button>
                  <ActionMenu className="om-card-more-menu" label="More" viewportAnchor="end" items={items} />
                  <button className="om-button om-button-primary om-email-card-action">Reply</button>
                </div>
              </div>
              <p>Email body</p>
            </article>
          </div>
        );
      `,
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env": "{}",
    },
  });
  script = result.outputFiles[0].text;
});

for (const width of [280, 400, 760]) {
  test(`More opens beside its trigger and stays inside a ${width}px reader`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.setContent(`
      <style>${css}</style>
      <div id="root" data-width="${width}"></div>
    `);
    await page.addScriptTag({ content: script });
    const trigger = page.getByRole("button", { name: "More", exact: true });
    const status = await page.getByText("Needs attention").boundingBox();
    const actions = await page.locator(".om-email-reader-actions").boundingBox();
    expect(status).not.toBeNull();
    expect(actions).not.toBeNull();
    if (width === 760) {
      expect(Math.abs(status!.y - actions!.y)).toBeLessThan(5);
    } else {
      expect(actions!.y).toBeGreaterThan(status!.y + status!.height);
    }
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const pane = await page.locator(".om-inbox-reading-pane").boundingBox();
    const triggerBox = await trigger.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(pane).not.toBeNull();
    expect(triggerBox).not.toBeNull();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(pane!.x);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(pane!.x + pane!.width);
    const desiredLeft = triggerBox!.x + triggerBox!.width - menuBox!.width;
    const maxLeft = pane!.x + pane!.width - menuBox!.width - 2;
    const expectedLeft = Math.max(pane!.x + 2, Math.min(desiredLeft, maxLeft));
    expect(Math.abs(menuBox!.x - expectedLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(menuBox!.y - (triggerBox!.y + triggerBox!.height + 4))).toBeLessThanOrEqual(1);
    for (const label of ["Details", "Spam", "Trash"]) {
      await page.getByRole("menuitem", { name: label }).click({ trial: true });
    }
    await page.screenshot({ path: info.outputPath(`more-menu-${width}.png`), fullPage: true });

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}
