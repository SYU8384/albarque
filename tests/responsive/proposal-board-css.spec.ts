import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps proposal decision briefs compact and responsive across board breakpoints", async ({ page }) => {
  const card = [
    '<article class="om-proposal-tile is-high">',
    '<button class="om-proposal-tile-review" type="button">',
    '<span class="om-proposal-tile-topline"><span class="om-proposal-priority">High priority</span><time>Today</time></span>',
    '<strong class="om-proposal-tile-title">A detailed proposal title that can safely take two lines</strong>',
    '</button>',
    '<ul class="om-proposal-tile-facts" aria-label="Proposal summary">',
    '<li class="om-proposal-tile-fact is-from"><strong>From</strong><span>Saikachi at Hollin University</span></li>',
    '<li class="om-proposal-tile-fact is-why"><strong>Why it matters</strong><span>This intentionally long rationale confirms the decision cue clips after two visual lines instead of pushing the card beyond its equal-height board layout.</span></li>',
    '<li class="om-proposal-tile-fact is-proposes"><strong>Proposes</strong><span>Projects + Relationships &middot; 2 items</span></li>',
    '</ul>',
    '<span class="om-proposal-tile-bottom"><span class="om-proposal-tile-metrics">2 sources &middot; 80%</span></span>',
    '</article>'
  ].join("");

  await page.setContent(
    '<style>' + css + '</style>' +
    '<main class="om-main-scroll" style="padding: 24px;">' +
    '<section class="om-proposal-board"><section class="om-proposal-board-group">' +
    '<header class="om-proposal-board-group-head"><h2>Conversations</h2><span>4</span></header>' +
    '<div class="om-proposal-tile-grid">' + card.repeat(4) + '</div>' +
    '</section></section></main>'
  );

  for (const [width, columns] of [[1440, 3], [1200, 3], [820, 2], [393, 1]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.locator(".om-proposal-tile-grid").evaluate((grid) => {
      const cards = Array.from(grid.querySelectorAll<HTMLElement>(".om-proposal-tile"));
      const rect = cards[0].getBoundingClientRect();
      const rationale = cards[0].querySelector<HTMLElement>(".om-proposal-tile-fact.is-why span");
      const rationaleStyle = rationale ? getComputedStyle(rationale) : null;
      const lineHeight = rationaleStyle ? Number.parseFloat(rationaleStyle.lineHeight) : 0;
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length,
        height: rect.height,
        rationaleLines: rationale && lineHeight ? rationale.getBoundingClientRect().height / lineHeight : 0,
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    });
    expect(layout.columns).toBe(columns);
    expect(layout.height).toBeGreaterThanOrEqual(width <= 620 ? 232 : 240);
    expect(layout.height).toBeLessThanOrEqual(width <= 620 ? 290 : 252);
    expect(layout.rationaleLines).toBeLessThanOrEqual(2.1);
    expect(layout.pageOverflow).toBe(false);
  }
});

test("keeps Email conversation evidence chips readable without a scrolling card body", async ({ page }) => {
  const conversationCard = [
    '<article class="om-proposal-tile om-proposal-conversation-tile">',
    '<div class="om-proposal-conversation-header"><span class="om-proposal-tile-topline"><span class="om-proposal-conversation-message-count">3 messages</span><time>Today</time></span><strong class="om-proposal-tile-title">A detailed conversation subject that safely spans two lines</strong><span class="om-proposal-conversation-sender">From notifications@example.com</span></div>',
    '<section class="om-proposal-conversation-proposals"><div class="om-proposal-conversation-proposals-heading"><span>Supports</span><strong>3 proposals</strong></div><div class="om-proposal-conversation-links"><button class="om-proposal-conversation-proposal"><span>Project</span><strong>A deliberately long project title that should wrap instead of clipping or scrolling</strong></button><button class="om-proposal-conversation-proposal"><span>Task</span><strong>Investigate the failed deployment and report the outcome</strong></button><button class="om-proposal-conversation-more">Show 1 more proposal</button></div></section>',
    '<div class="om-proposal-conversation-footer"><button class="om-proposal-tile-source">Preview email</button></div>',
    '</article>'
  ].join("");

  await page.setContent(
    '<style>' + css + '</style>' +
    '<main class="om-main-scroll" style="padding: 24px;"><section class="om-proposal-board"><section class="om-proposal-board-group"><div class="om-proposal-tile-grid">' + conversationCard.repeat(3) + '</div></section></section></main>'
  );

  for (const [width, columns] of [[1440, 3], [820, 2], [393, 1]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.locator(".om-proposal-tile-grid").evaluate((grid) => {
      const card = grid.querySelector<HTMLElement>(".om-proposal-conversation-tile");
      const links = card?.querySelector<HTMLElement>(".om-proposal-conversation-links");
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length,
        cardScrolls: card ? card.scrollHeight > card.clientHeight : true,
        linksOverflowY: links ? getComputedStyle(links).overflowY : "missing",
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    });
    expect(layout.columns).toBe(columns);
    expect(layout.cardScrolls).toBe(false);
    expect(layout.linksOverflowY).not.toBe("auto");
    expect(layout.linksOverflowY).not.toBe("scroll");
    expect(layout.pageOverflow).toBe(false);
  }
});
