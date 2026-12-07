import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps the phone chat rail visible above the Manager conversation", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await page.setContent(`
    <style>${css}</style>
    <main class="om-main" style="height: 680px">
      <section class="om-primary-surface">
        <div class="manager-conversations-layout">
          <aside class="manager-conversation-rail" aria-label="Manager chats and routines">
            <button class="manager-new-chat" type="button">New chat</button>
            <p class="manager-rail-heading">Chats</p>
            <div class="manager-conversation-list"><p class="manager-rail-empty">Your conversations will appear here.</p></div>
          </aside>
          <main class="manager-conversation-main">
            <section class="chat-surface"><header class="chat-header"><h2>Talk to Mina.</h2></header><div class="chat-thread">Conversation</div></section>
          </main>
        </div>
      </section>
    </main>
  `);

  const layout = await page.evaluate(() => {
    const rail = document.querySelector<HTMLElement>(".manager-conversation-rail")!;
    const heading = document.querySelector<HTMLElement>(".manager-rail-heading")!;
    const empty = document.querySelector<HTMLElement>(".manager-rail-empty")!;
    const main = document.querySelector<HTMLElement>(".manager-conversation-main")!;
    const railBox = rail.getBoundingClientRect();
    const headingBox = heading.getBoundingClientRect();
    const emptyBox = empty.getBoundingClientRect();
    const mainBox = main.getBoundingClientRect();
    return { railBottom: railBox.bottom, headingBottom: headingBox.bottom, emptyBottom: emptyBox.bottom, mainTop: mainBox.top };
  });

  expect(layout.headingBottom).toBeLessThanOrEqual(layout.railBottom + 1);
  expect(layout.emptyBottom).toBeLessThanOrEqual(layout.railBottom + 1);
  expect(layout.mainTop).toBeGreaterThanOrEqual(layout.emptyBottom - 1);
});
