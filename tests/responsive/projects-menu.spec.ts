import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";

let script: string;
let css: string;

test.beforeAll(async () => {
  const fixture = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ProjectsSurface } from "./src/components/manager-workspace/ProjectsSurface";
import messages from "./messages/en.json";

const project = { id: "paper", title: "Transit Equity Papers with Prof. Hale", summary: "Paper revisions", status: "active" };
const filename = "城市更新与社区治理资源_" + "ManuscriptRevision".repeat(10) + ".docx";
window.fetch = async (url) => {
  const path = String(url).split("?")[0];
  if (path === "/api/projects/paper") return Response.json({ project });
  if (path === "/api/projects/paper/correspondence") return Response.json({
    correspondence: {
      emails: [
        { id: "earlier", receivedAt: "2026-11-05T03:00:00Z", sender: "Prof. Hale", subject: "Paper revisions",
          direction: "outgoing", summary: "Earlier revision sent" },
        { id: "latest", receivedAt: "2026-11-06T03:00:00Z", sender: "Prof. Hale", subject: "Data confirmation",
          direction: "incoming", summary: "Reply with attachments" },
        { id: "received", receivedAt: "2026-11-06T04:15:00Z", sender: "Prof. Hale", subject: "Data confirmation",
          direction: "incoming", summary: "I have confirmed the coding notes.", fromLinkedConversation: true, accountKey: "mailbox", threadKey: "paper" },
        { id: "followup", receivedAt: "2026-11-06T04:25:00Z", sender: "Prof. Hale", subject: "Data confirmation",
          direction: "incoming", summary: "Please check the table estimates.", fromLinkedConversation: true, accountKey: "mailbox", threadKey: "paper" },
      ],
      files: [{ id: "file", messageId: "latest", filename }],
      milestones: [{ title: "Data-confirmation attachments received", sourceId: "latest", summary: "Two files arrived." }],
      handoff: { state: "needs_review", status: "The latest reply needs review.", sourceIds: ["latest"] },
      unavailableCount: 0,
    }
  });
  return Response.json({ projects: [{ ...project, title: "Research" }] });
};
createRoot(document.querySelector("#root")).render(
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo">
    <ProjectsSurface active />
  </NextIntlClientProvider>
);`,
    },
    outfile: "projects-menu-fixture.js",
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "projects-navigation-fixture",
      setup(build) {
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: "export const useSearchParams = () => new URLSearchParams();",
        }));
      },
    }],
  });
  script = fixture.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  css = readFileSync("src/app/globals.css", "utf8") + fixture.outputFiles.find(file => file.path.endsWith(".css"))!.text;
});

for (const width of [390, 1280]) {
  test(`project actions stay clickable outside a short scroll area at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 365 });
    await page.setContent(`<style>${css}
      body { margin: 0; }
      #root > div { height: 224px; }
    </style><div id="root"></div>`);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addScriptTag({ content: script });

    const trigger = page.getByRole("button", { name: "Actions for Research" });
    await trigger.click({ timeout: 3000 });
    const remove = page.getByRole("button", { name: "Delete project…" });
    await expect(remove).toBeVisible();
    await expect.poll(() => remove.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    const triggerBox = (await trigger.boundingBox())!;
    await page.evaluate(() => {
      window.addEventListener("resize", () => {
        document.documentElement.dataset.fixtureResized = "true";
      }, { once: true });
    });
    await page.setViewportSize({ width, height: Math.ceil(triggerBox.y + triggerBox.height + 30) });
    await expect(page.locator("html")).toHaveAttribute("data-fixture-resized", "true");
    await trigger.press("Enter");
    await expect(remove).toBeVisible();
    const deleteBox = (await remove.boundingBox())!;
    expect(deleteBox.y + deleteBox.height).toBeLessThan(triggerBox.y);
    await remove.click();
    await expect(page.getByRole("dialog", { name: "Delete project?" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`project timeline fits long attachment names and keeps its controls usable at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 860 });
    await page.route("https://projects.fixture/projects", route => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}</style><div id="root"></div>`,
    }));
    await page.goto("https://projects.fixture/projects");
    await page.addScriptTag({ content: script });

    await page.getByRole("button", { name: "Research Paper revisions" }).click();
    await expect(page.getByRole("heading", { name: "Transit Equity Papers with Prof. Hale" })).toBeVisible();
    const overview=page.getByRole("region", { name: "Overview", exact:true });
    await expect(overview.getByRole("heading", { name: "Current status", exact:true })).toBeVisible();
    await expect(overview).toContainText("Needs review");
    await expect(overview).toContainText("2 new replies to review");
    await overview.getByRole("button", { name: "View new replies" }).click();
    await expect(page.locator('[data-project-email="followup"]')).toBeFocused();
    await expect(page.getByText("Data-confirmation attachments received")).toHaveCount(0);
    await expect(page.getByText("1 earlier message in this conversation")).toBeVisible();
    await page.getByText("1 earlier message in this conversation").click();
    await expect(page.getByText("I have confirmed the coding notes.")).toBeVisible();
    await page.getByRole("button", { name: "Show full timeline" }).click();
    await page.getByText("1 attachment", { exact: true }).click();
    const attachment = page.getByRole("link", { name: /ManuscriptRevision/ });
    await expect(attachment).toHaveAttribute("href", "/api/email/messages/latest/attachments/file?save_as=1");
    expect(await attachment.evaluate(link => link.scrollWidth <= link.clientWidth)).toBe(true);
    const detail = page.locator("#root > div");
    expect(await detail.evaluate(container => container.scrollWidth <= container.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("project-timeline.png"), fullPage: true });

    await page.getByRole("checkbox", { name: "Key updates only", exact:true }).check();
    await expect(page.getByText("Earlier revision sent")).toHaveCount(0);
    await expect(page.getByText("Data-confirmation attachments received")).toBeVisible();
    await page.getByRole("tab", { name: "Files 1" }).click();
    await expect(page.getByRole("link", { name: /Save .*ManuscriptRevision/ })).toBeVisible();
  });
}
