import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

test("keeps shared app chrome phone-safe without reintroducing bottom navigation", () => {
  expect(css).toContain("--om-safe-area-top: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px));");
  expect(css).toContain('html[data-native-insets="root-padded"]');
  expect(css).toContain("min-height: 44px;");
  expect(css).toContain(".om-inline-form > .om-button");
  expect(css).not.toContain(".om-mobile-tabs {");
});

test("keeps sign-in password visibility and remember-me controls within the card at desktop and phone widths", async ({ page }) => {
  await page.setContent(`
    <style>${css}</style>
    <main class="auth-shell">
      <section class="auth-card">
        <form class="auth-form">
          <label>Email<input type="email" value="creator@example.com" /></label>
          <div class="auth-field"><label>Password</label><span class="auth-password-field"><input type="password" value="password123" /><button class="auth-password-toggle" aria-label="Show password" type="button">Eye</button></span></div>
          <label class="auth-remember-me"><input checked type="checkbox" />Remember me</label>
          <button class="connect-button" type="submit">Sign in</button>
        </form>
      </section>
    </main>
  `);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 393, height: 851 }]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => {
      const passwordField = document.querySelector<HTMLElement>(".auth-password-field")!;
      const passwordInput = passwordField.querySelector<HTMLElement>("input")!;
      const toggle = passwordField.querySelector<HTMLElement>("button")!;
      const rememberMe = document.querySelector<HTMLElement>(".auth-remember-me")!;
      const card = document.querySelector<HTMLElement>(".auth-card")!;
      const fieldBox = passwordField.getBoundingClientRect();
      const inputBox = passwordInput.getBoundingClientRect();
      const toggleBox = toggle.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      return {
        cardLeft: cardBox.left,
        cardRight: cardBox.right,
        fieldLeft: fieldBox.left,
        fieldRight: fieldBox.right,
        inputRight: inputBox.right,
        toggleLeft: toggleBox.left,
        toggleRight: toggleBox.right,
        toggleHeight: toggleBox.height,
        rememberMeHeight: rememberMe.getBoundingClientRect().height,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
      };
    });

    expect(layout.cardLeft).toBeGreaterThanOrEqual(0);
    expect(layout.cardRight).toBeLessThanOrEqual(viewport.width + 1);
    expect(layout.fieldLeft).toBeGreaterThanOrEqual(layout.cardLeft);
    expect(layout.fieldRight).toBeLessThanOrEqual(layout.cardRight);
    expect(layout.inputRight).toBeLessThanOrEqual(layout.fieldRight + 1);
    expect(layout.toggleLeft).toBeGreaterThanOrEqual(layout.fieldLeft);
    expect(layout.toggleRight).toBeLessThanOrEqual(layout.fieldRight + 1);
    expect(layout.toggleHeight).toBeGreaterThanOrEqual(40);
    expect(layout.rememberMeHeight).toBeGreaterThanOrEqual(44);
    expect(layout.scrollWidth).toBe(layout.clientWidth);
  }
});

test("keeps short email triage chips compact in desktop and mobile reading panes", async ({ page }) => {
  await page.setContent(`
    <style>${css}</style>
    <div class="om-inbox-reading-pane" data-mobile-open="true" style="height: 720px;">
      <article class="email-draft-card om-email-message-card om-email-reading-pane-card">
        <div class="email-draft-head"><div><small>sender@example.com</small><strong>Short email</strong></div></div>
        <div class="email-action-items" aria-label="Triage summary">
          <span class="om-priority-chip priority-medium">Medium</span>
          <span class="om-outcome-status">Important</span>
        </div>
        <p>test</p>
      </article>
    </div>
  `);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 393, height: 851 }]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".om-email-reading-pane-card")!;
      const triageRow = document.querySelector<HTMLElement>(".email-action-items")!;
      const chips = Array.from(triageRow.querySelectorAll<HTMLElement>("span"));
      return {
        cardHeight: card.getBoundingClientRect().height,
        triageRowHeight: triageRow.getBoundingClientRect().height,
        chipHeights: chips.map((chip) => chip.getBoundingClientRect().height),
        alignContent: getComputedStyle(card).alignContent
      };
    });

    expect(layout.alignContent).toBe("start");
    expect(layout.triageRowHeight).toBeLessThan(40);
    expect(layout.chipHeights.every((height) => height < 40)).toBe(true);
    expect(layout.cardHeight).toBeGreaterThan(layout.triageRowHeight + 100);
  }
});

test("uses the full phone width for a rich email while keeping reader actions on one row", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await page.setContent(`
    <style>${css}</style>
    <div class="om-inbox-reading-pane" data-mobile-open="true" style="height: 851px;">
      <div class="om-inbox-mobile-message-header"><button class="om-inbox-mobile-back" aria-label="Back to Inbox" type="button">←</button><div><span>sender@example.com</span><strong>Welcome</strong></div></div>
      <article class="email-draft-card om-email-message-card om-email-reading-pane-card">
        <div class="email-draft-head"><div><small>sender@example.com</small><strong>Welcome</strong></div></div>
        <div class="om-email-card-actions om-email-sticky-actions">
          <button class="om-button om-email-card-action">Flag</button>
          <button class="om-button om-email-card-action">Pin</button>
          <button class="om-button om-email-card-action">Reply</button>
          <button class="om-button om-email-card-action om-email-analysis-action">Analyze</button>
          <button class="om-button om-email-card-action">Forward</button>
          <button class="om-button om-email-card-action">Move</button>
          <button class="om-button om-email-card-action">More</button>
        </div>
        <section class="om-inbox-reading-message">
          <h3>Message</h3>
          <dl class="om-message-metadata"><div><dt>From</dt><dd>sender@example.com</dd></div></dl>
          <div class="om-email-thread"><article class="om-email-thread-item"><div class="om-email-thread-html"><table style="width: 600px; table-layout: fixed"><tr><td style="width: 15px"></td><td data-email-content-cell style="width: 540px"><img alt="Earth" style="width: 270px; height: 140px" /><p>Responsive content needs to stay inside the phone reader.</p></td></tr></table></div></article></div>
        </section>
      </article>
    </div>
  `);

  const layout = await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".om-inbox-reading-pane")!;
    const card = document.querySelector<HTMLElement>(".om-email-reading-pane-card")!;
    const actions = document.querySelector<HTMLElement>(".om-email-card-actions")!;
    const buttons = Array.from(actions.querySelectorAll<HTMLElement>("button"));
    const html = document.querySelector<HTMLElement>(".om-email-thread-html")!;
    const contentCell = html.querySelector<HTMLElement>("[data-email-content-cell]")!;
    const table = html.querySelector<HTMLElement>("table")!;
    const image = html.querySelector<HTMLElement>("img")!;
    const header = document.querySelector<HTMLElement>(".email-draft-head")!;
    const metadata = document.querySelector<HTMLElement>(".om-message-metadata")!;
    const paneBox = pane.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    const tableBox = table.getBoundingClientRect();
    return {
      cardLeft: cardBox.left,
      cardWidth: cardBox.width,
      paneLeft: paneBox.left,
      paneWidth: paneBox.width,
      actionRowHeight: actions.getBoundingClientRect().height,
      buttonWidths: buttons.map((button) => button.getBoundingClientRect().width),
      buttonHeights: buttons.map((button) => button.getBoundingClientRect().height),
      htmlLeft: html.getBoundingClientRect().left,
      htmlWidth: html.getBoundingClientRect().width,
      htmlRight: html.getBoundingClientRect().right,
      contentCellWidth: contentCell.getBoundingClientRect().width,
      contentCellRight: contentCell.getBoundingClientRect().right,
      htmlScrollWidth: html.scrollWidth,
      htmlClientWidth: html.clientWidth,
      tableRight: tableBox.right,
      imageRight: image.getBoundingClientRect().right,
      headerDisplay: getComputedStyle(header).display,
      metadataDisplay: getComputedStyle(metadata).display,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      backBox: (() => {
        const box = document.querySelector<HTMLElement>(".om-inbox-mobile-back")!.getBoundingClientRect();
        return { left: box.left, top: box.top, width: box.width, height: box.height };
      })(),
    };
  });

  expect(layout.backBox.width).toBeGreaterThanOrEqual(44);
  expect(layout.backBox.height).toBeGreaterThanOrEqual(44);
  expect(layout.backBox.left).toBeGreaterThanOrEqual(0);
  expect(layout.backBox.top).toBeGreaterThanOrEqual(0);
  expect(layout.backBox.top).toBeLessThan(64);
  expect(layout.cardLeft).toBeCloseTo(layout.paneLeft, 0);
  expect(layout.cardWidth).toBeCloseTo(layout.paneWidth, 0);
  expect(layout.actionRowHeight).toBeGreaterThanOrEqual(52);
  expect(layout.actionRowHeight).toBeLessThanOrEqual(64);
  expect(layout.buttonWidths.every((width) => width === 44)).toBe(true);
  expect(layout.buttonHeights.every((height) => height >= 44)).toBe(true);
  expect(layout.htmlLeft).toBe(0);
  expect(layout.htmlWidth).toBe(393);
  expect(layout.htmlRight).toBe(393);
  expect(layout.contentCellWidth).toBeGreaterThan(layout.htmlWidth * 0.8);
  expect(layout.contentCellRight).toBeLessThanOrEqual(393);
  expect(layout.htmlScrollWidth).toBe(layout.htmlClientWidth);
  expect(layout.tableRight).toBeLessThanOrEqual(393);
  expect(layout.imageRight).toBeLessThanOrEqual(393);
  expect(layout.headerDisplay).toBe("none");
  expect(layout.metadataDisplay).toBe("none");
  expect(layout.scrollWidth).toBe(layout.clientWidth);
});

test("adapts rendered rich email to the active dark theme", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await page.setContent(`
    <style>${css}</style>
    <main data-theme="dark">
      <div class="om-email-thread-html">
        <table style="background: #ffffff; color: #222222"><tr><td data-email-dark-content style="background: #ffffff; color: #222222"><h1>Readable newsletter</h1><p>Dark email content keeps its contrast without altering images.</p></td></tr></table>
      </div>
    </main>
  `);

  const colors = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>(".om-email-thread-html")!;
    const content = document.querySelector<HTMLElement>("[data-email-dark-content]")!;
    return {
      canvasBackground: getComputedStyle(canvas).backgroundColor,
      canvasColor: getComputedStyle(canvas).color,
      contentBackground: getComputedStyle(content).backgroundColor,
      contentColor: getComputedStyle(content).color,
    };
  });

  expect(colors.canvasBackground).toBe("rgb(24, 30, 34)");
  expect(colors.canvasColor).toBe("rgb(241, 244, 246)");
  expect(colors.contentBackground).toBe("rgba(0, 0, 0, 0)");
  expect(colors.contentColor).toBe("rgb(241, 244, 246)");
});

test("keeps the seven-action reader rail and its action sheet reachable at 360px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.setContent([
    "<style>", css, "</style>",
    '<div class="om-inbox-reading-pane" data-mobile-open="true"><div class="om-email-card-actions om-email-sticky-actions">',
    '<button class="om-button om-email-card-action"><span>Flag</span></button>',
    '<button class="om-button om-email-card-action"><span>Pin</span></button>',
    '<button class="om-button om-email-card-action"><span>Reply</span></button>',
    '<button class="om-button om-email-card-action om-email-analysis-action"><span>Analyze</span></button>',
    '<button class="om-button om-email-card-action"><span>Forward</span></button>',
    '<button class="om-button om-email-card-action"><span>Move</span></button>',
    '<button class="om-button om-email-card-action"><span>More</span></button>',
    "</div></div>",
    '<div class="om-mobile-email-action-sheet-shell"><button class="om-mobile-email-action-sheet-overlay" aria-label="Close Reply actions"></button><section class="om-mobile-email-action-sheet"><div class="om-mobile-email-action-sheet-header"><span>Reply</span><button>Close</button></div><div class="om-mobile-email-action-sheet-list"><button class="om-button om-email-card-action">Write reply</button></div></section></div>',
  ].join(""));

  const layout = await page.evaluate(() => {
    const rail = document.querySelector<HTMLElement>(".om-email-card-actions")!;
    const sheet = document.querySelector<HTMLElement>(".om-mobile-email-action-sheet")!;
    const buttons = Array.from(rail.querySelectorAll<HTMLElement>("button"));
    const sheetBox = sheet.getBoundingClientRect();
    return {
      railHeight: rail.getBoundingClientRect().height,
      buttonWidths: buttons.map((button) => button.getBoundingClientRect().width),
      buttonHeights: buttons.map((button) => button.getBoundingClientRect().height),
      sheetLeft: sheetBox.left,
      sheetRight: sheetBox.right,
      sheetBottom: sheetBox.bottom,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });

  expect(layout.railHeight).toBeGreaterThanOrEqual(52);
  expect(layout.buttonWidths.every((width) => width === 44)).toBe(true);
  expect(layout.buttonHeights.every((height) => height >= 44)).toBe(true);
  expect(layout.sheetLeft).toBeGreaterThanOrEqual(0);
  expect(layout.sheetRight).toBeLessThanOrEqual(360);
  expect(layout.sheetBottom).toBeLessThanOrEqual(800);
  expect(layout.scrollWidth).toBe(layout.clientWidth);
});
test("does not double-apply a phone system inset inside Android's natively padded viewport", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await page.setContent(`
    <style>${css}\n:root { --safe-area-inset-top: 64px; }</style>
    <header class="om-brand-header"><strong>Albarque</strong></header>
  `);

  const header = page.locator(".om-brand-header");
  const browserPaddingTop = await header.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingTop));
  await page.evaluate(() => document.documentElement.setAttribute("data-native-insets", "root-padded"));
  const nativePaddingTop = await header.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingTop));

  expect(browserPaddingTop).toBe(64);
  expect(nativePaddingTop).toBe(12);
});

test("applies the drawer-only shell and compact Inbox layers at the supported viewport matrix", async ({ page }) => {
  await page.setContent(`
    <style>${css}\n:root { --safe-area-inset-top: 24px; }</style>
    <div class="om-app-shell">
      <header class="om-brand-header">
        <button class="om-icon-button" aria-label="Open menu">Menu</button>
        <strong>Albarque</strong>
      </header>
      <aside class="om-sidebar"><button class="om-nav-item">Desktop navigation</button></aside>
      <main class="om-main">
        <section class="om-primary-surface" data-primary-surface="inbox">
          <div class="om-main-header om-inbox-page-header">
            <div><h1 class="om-main-header-eyebrow om-main-header-single-title">Inbox</h1></div>
            <div class="om-main-header-spacer"></div>
            <div class="om-main-header-actions"><button class="om-button">Compose</button><button class="om-button">More</button></div>
          </div>
          <div class="om-main-scroll om-inbox-main-scroll">
            <div class="om-inbox-controls">
              <div class="om-inbox-primary-rails">
                <div class="om-inbox-filters om-inbox-workflow-rail">
                  <span class="om-filter-rail-label">Workflow</span>
                  <button class="om-filter-chip">Suggestions</button><button class="om-filter-chip">Important</button>
                  <button class="om-filter-chip">FYI</button><button class="om-filter-chip">Done</button>
                </div>
                <div class="om-inbox-filters om-category-filter-rail" aria-label="My categories">
                  <div class="om-category-menu">
                    <button class="om-filter-chip om-category-menu-trigger">Customize</button>
                    <div class="om-category-menu-list" role="menu" aria-label="Categories" hidden>
                      <button role="menuitem">All categories</button>
                      <div class="om-category-menu-row"><button role="menuitem">Research <span class="om-filter-count">(1)</span></button><button class="om-category-pin">Pin</button></div>
                      <button class="om-category-menu-manage" role="menuitem">Manage categories &amp; workflows</button>
                    </div>
                  </div>
                  <div class="om-category-chip-strip" aria-label="Displayed categories">
                    <button class="om-filter-chip om-category-pinned-chip">Hollin <span class="om-filter-count">(14)</span></button>
                    <button class="om-filter-chip om-category-pinned-chip">Work <span class="om-filter-count">(8)</span></button>
                  </div>
                </div>
              </div>
              <div class="om-inbox-category-picker-shell" data-open="false">
                <section class="om-inbox-category-picker-panel" role="dialog" aria-labelledby="inbox-category-picker-title">
                  <div class="om-inbox-category-picker-header"><div><span>Inbox</span><h2 id="inbox-category-picker-title">Customize Inbox</h2></div><button class="om-inbox-refine-back">Done</button></div>
                  <div class="om-inbox-category-picker-content">
                    <button class="om-category-picker-row">All categories</button>
                    <div class="om-category-picker-list">
                      <div class="om-category-picker-row"><button>Hollin <span class="om-filter-count">(14)</span></button><button class="om-category-pin">Pin</button></div>
                      <div class="om-category-picker-row"><button>Work <span class="om-filter-count">(8)</span></button><button class="om-category-pin">Pin</button></div>
                    </div>
                    <button class="om-button om-category-picker-manage">Manage categories &amp; workflows</button>
                  </div>
                </section>
              </div>
              <div class="om-inbox-search"><input aria-label="Search mail" /></div>
              <div class="om-inbox-quick-filters" aria-label="Quick Inbox filters">
                <span class="om-inbox-quick-filter"><button class="om-inbox-quick-filter-toggle" aria-label="Flagged" aria-pressed="false">Flag</button><span class="om-inbox-quick-filter-tooltip" role="tooltip">Flagged</span></span>
                <span class="om-inbox-quick-filter"><button class="om-inbox-quick-filter-toggle" aria-label="Unread" aria-pressed="false">Unread</button><span class="om-inbox-quick-filter-tooltip" role="tooltip">Unread</span></span>
              </div>
              <div class="om-inbox-refine-control">
                <button class="om-button om-inbox-refine-trigger">Refine</button>
                <div class="om-inbox-refine-shell" data-open="false">
                  <div class="om-inbox-refine-overlay"></div>
                  <section class="om-inbox-refine-panel">
                    <div class="om-inbox-refine-header">
                      <div><span>Inbox</span><h2>Refine messages</h2></div>
                      <button class="om-inbox-refine-back"><span>Inbox</span></button>
                    </div>
                    <div class="om-inbox-filter-controls"><label><span>Sort</span><select><option>Newest first</option></select></label><label><span>Priority</span><select><option>All</option></select></label></div>
                  </section>
                </div>
              </div>
            </div>
            <div class="om-inbox-content"><div class="om-inbox-split-layout">
              <div class="om-inbox-message-list">${Array.from({ length: 30 }, (_, index) => `<article class="om-inbox-list-row"><button class="om-inbox-list-row-button">Message ${index + 1}</button></article>`).join("")}</div>
              <div class="om-inbox-reading-pane" data-mobile-open="false">
                <article class="email-draft-card om-email-message-card om-email-reading-pane-card">
                  <div class="email-draft-head"><div><small>sender@example.com</small><strong>Selected message</strong></div></div>
                  <div class="email-action-items"><span>Medium</span><span>Important</span></div>
                  <p>Message summary</p>
                  <div class="email-action-items"><button class="om-button">Reply</button><button class="om-button">Archive</button></div>
                  <section class="om-inbox-reading-message"><h3>Message</h3><p>Message body is visible in the reading pane.</p></section>
                </article>
              </div>
            </div></div>
          </div>
        </section>
      </main>
      <div class="om-drawer-overlay" data-open="true"></div>
      <aside class="om-drawer" data-open="true" aria-label="Navigation menu">
        <div class="om-drawer-header"><strong>Albarque</strong><button>Close</button></div>
        <div class="om-drawer-navigation">
          <div class="om-sidebar-kicker">Workspace</div>
          <div class="om-sidebar-section">
            <button class="om-nav-item">Manager</button><button class="om-nav-item">Inbox</button>
            <button class="om-nav-item">Review</button><button class="om-nav-item">Work</button>
            <button class="om-nav-item">Opportunities</button><button class="om-nav-item">Relationships</button>
            <button class="om-nav-item">Knowledge</button><button class="om-nav-item">Settings</button>
          </div>
        </div>
      </aside>
    </div>
  `);

  for (const viewport of [{ width: 393, height: 851 }, { width: 568, height: 1264 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(viewport);
    await expect(page.locator(".om-sidebar")).toBeHidden();
    await expect(page.locator(".om-mobile-tabs")).toHaveCount(0);
    await expect(page.locator(".om-drawer-navigation")).toBeVisible();
    await expect(page.getByRole("button", { name: "Opportunities" })).toBeVisible();
    await expect(page.locator(".om-inbox-reading-pane")).toBeHidden();
    await expect(page.locator(".om-inbox-message-list")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Hollin (14)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Work (8)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Customize" })).toBeVisible();
    expect(await page.getByRole("button", { name: "Hollin (14)" }).evaluate((element) => element.closest(".om-inbox-refine-shell") === null)).toBe(true);
    await expect(page.getByText(/Focus total:/)).toHaveCount(0);

    const compactInboxLayout = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
      };
      return {
        controls: box(".om-inbox-controls"),
        workflow: box(".om-inbox-workflow-rail"),
        categories: box(".om-category-filter-rail"),
        customize: box(".om-category-menu-trigger"),
        categoryChips: box(".om-category-chip-strip"),
        search: box(".om-inbox-search"),
        quickFilters: box(".om-inbox-quick-filters"),
        refine: box(".om-inbox-refine-control"),
        list: box(".om-inbox-message-list")
      };
    });
    for (const lane of [compactInboxLayout.controls, compactInboxLayout.workflow, compactInboxLayout.categories, compactInboxLayout.search, compactInboxLayout.quickFilters, compactInboxLayout.refine, compactInboxLayout.list]) {
      expect(lane.left).toBeGreaterThanOrEqual(0);
      expect(lane.right).toBeLessThanOrEqual(viewport.width + 1);
    }
    expect(compactInboxLayout.list.width).toBeGreaterThanOrEqual(compactInboxLayout.controls.width - 1);
    expect(compactInboxLayout.categories.width).toBeGreaterThanOrEqual(compactInboxLayout.controls.width - 1);
    expect(compactInboxLayout.workflow.scrollWidth).toBeGreaterThanOrEqual(compactInboxLayout.workflow.clientWidth);
    expect(compactInboxLayout.categoryChips.scrollWidth).toBeGreaterThanOrEqual(compactInboxLayout.categoryChips.clientWidth);
    expect(compactInboxLayout.customize.left).toBeLessThanOrEqual(compactInboxLayout.categoryChips.left);

    const categoryMenu = page.locator(".om-category-menu-list");
    await categoryMenu.evaluate((element) => { (element as HTMLElement).hidden = false; });
    const categoryMenuBox = await categoryMenu.boundingBox();
    expect(categoryMenuBox?.x).toBeGreaterThanOrEqual(0);
    expect((categoryMenuBox?.x ?? 0) + (categoryMenuBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    await categoryMenu.evaluate((element) => { (element as HTMLElement).hidden = true; });
    await expectNoHorizontalPageOverflow(page);

    await page.locator(".om-inbox-reading-pane").evaluate((element) => element.setAttribute("data-mobile-open", "true"));
    await expect(page.locator(".om-inbox-reading-pane")).toBeVisible();
    const detailBox = await page.locator(".om-inbox-reading-pane").boundingBox();
    expect(detailBox?.width).toBe(viewport.width);
    expect(detailBox?.height).toBe(viewport.height);
    await page.locator(".om-inbox-reading-pane").evaluate((element) => element.setAttribute("data-mobile-open", "false"));

    await page.locator(".om-inbox-refine-shell").evaluate((element) => element.setAttribute("data-open", "true"));
    await expect(page.locator(".om-inbox-refine-panel")).toBeVisible();
    const refineBox = await page.locator(".om-inbox-refine-panel").boundingBox();
    expect(refineBox?.x).toBeGreaterThanOrEqual(0);
    expect((refineBox?.x ?? 0) + (refineBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    const refineHeader = page.locator(".om-inbox-refine-header");
    const refineBack = refineHeader.locator(".om-inbox-refine-back");
    await expect(refineBack).toBeVisible();
    const refineHeaderPaddingTop = await refineHeader.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingTop));
    const refineBackBox = await refineBack.boundingBox();
    expect(refineHeaderPaddingTop).toBeGreaterThanOrEqual(36);
    expect(refineBackBox?.height).toBeGreaterThanOrEqual(44);
    expect(refineBackBox?.y).toBeGreaterThanOrEqual(24);
    const flaggedBox = await page.getByRole("button", { name: "Flagged" }).boundingBox();
    const unreadBox = await page.getByRole("button", { name: "Unread" }).boundingBox();
    expect(flaggedBox?.y).toBe(unreadBox?.y);
    expect(flaggedBox?.height).toBeGreaterThanOrEqual(36);
    expect(unreadBox?.height).toBeGreaterThanOrEqual(36);
    await page.locator(".om-inbox-refine-shell").evaluate((element) => element.setAttribute("data-open", "false"));

    await page.locator(".om-inbox-category-picker-shell").evaluate((element) => element.setAttribute("data-open", "true"));
    const picker = page.locator(".om-inbox-category-picker-panel");
    await expect(picker).toBeVisible();
    await expect(page.getByRole("heading", { name: "Customize Inbox" })).toBeVisible();
    await expect(page.getByRole("button", { name: "All categories" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Manage categories & workflows" })).toBeVisible();
    const pickerBox = await picker.boundingBox();
    expect(pickerBox?.width).toBe(viewport.width);
    expect(pickerBox?.height).toBe(viewport.height);
    await page.locator(".om-inbox-category-picker-shell").evaluate((element) => element.setAttribute("data-open", "false"));
  }

  await page.locator(".om-drawer, .om-drawer-overlay").evaluateAll((elements) => elements.forEach((element) => element.remove()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".om-sidebar")).toBeVisible();
  await expect(page.locator(".om-inbox-reading-pane")).toBeVisible();
  await expect(page.getByRole("button", { name: "Hollin (14)" })).toBeVisible();
  await expect(page.locator(".om-inbox-refine-header")).toBeHidden();
  await expect(page.locator(".om-mobile-tabs")).toHaveCount(0);
  const desktopCategoryMenu = page.locator(".om-category-menu-list");
  await desktopCategoryMenu.evaluate((element) => {
    element.classList.add("om-category-menu-list-portal");
    element.removeAttribute("hidden");
    document.body.append(element);
    for (let index = 0; index < 20; index += 1) {
      const item = document.createElement("button");
      item.setAttribute("role", "menuitem");
      item.textContent = `Category ${index + 1}`;
      element.append(item);
    }
    Object.assign((element as HTMLElement).style, { left: "64px", top: "120px" });
  });
  const desktopCategoryMenuLayout = await desktopCategoryMenu.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      position: style.position,
      overflowY: style.overflowY,
      top: rect.top,
      bottom: rect.bottom,
      clientHeight: (element as HTMLElement).clientHeight,
      scrollHeight: (element as HTMLElement).scrollHeight
    };
  });
  expect(desktopCategoryMenuLayout.position).toBe("fixed");
  expect(desktopCategoryMenuLayout.overflowY).toBe("auto");
  expect(desktopCategoryMenuLayout.top).toBeGreaterThanOrEqual(0);
  expect(desktopCategoryMenuLayout.bottom).toBeLessThanOrEqual(900);
  expect(desktopCategoryMenuLayout.scrollHeight).toBeGreaterThan(desktopCategoryMenuLayout.clientHeight);
  const desktopLayout = await page.evaluate(() => {
    const metrics = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight
      };
    };

    return {
      main: metrics(".om-main"),
      surface: metrics(".om-primary-surface"),
      list: metrics(".om-inbox-message-list"),
      pane: metrics(".om-inbox-reading-pane"),
      message: metrics(".om-inbox-reading-message")
    };
  });
  expect(desktopLayout.surface.height).toBeLessThanOrEqual(desktopLayout.main.height + 1);
  expect(desktopLayout.main.scrollHeight).toBeLessThanOrEqual(desktopLayout.main.clientHeight + 1);
  expect(desktopLayout.list.scrollHeight).toBeGreaterThan(desktopLayout.list.clientHeight);
  expect(desktopLayout.message.top).toBeGreaterThanOrEqual(desktopLayout.pane.top);
  expect(desktopLayout.message.bottom).toBeLessThanOrEqual(desktopLayout.pane.bottom);
  await expectNoHorizontalPageOverflow(page);
});

test("keeps Category Manager creation usable at phone and tablet widths", async ({ page }) => {
  await page.setContent(`
    <style>${css}\n.om-category-manager { animation: none !important; }</style>
    <div class="om-sheet-overlay om-category-manager-overlay">
      <section class="om-sheet om-category-manager" role="dialog" aria-labelledby="category-title">
        <header class="om-sheet-header om-category-manager-header">
          <button class="om-icon-button" aria-label="Back">Back</button>
          <div class="om-category-manager-heading"><h2 id="category-title">New category</h2></div>
          <button class="om-icon-button" aria-label="Close">Close</button>
        </header>
        <div class="om-sheet-body om-category-manager-body">
          <form class="om-category-create">
            <div class="om-category-create-fields">
              <label class="om-field"><span class="om-label">Name</span><input class="om-input" value="Hollin" /></label>
              <label class="om-field"><span class="om-label">What belongs in this category?</span><textarea class="om-input" rows="6">Mail from hollin.jp</textarea></label>
              <p class="om-hint">Future mail is matched automatically. Existing mail stays unchanged unless you review it explicitly.</p>
              ${Array.from({ length: 12 }, (_, index) => `<p class="om-hint">Responsive content check ${index + 1}</p>`).join("")}
            </div>
            <footer class="om-category-create-footer">
              <button type="button" class="om-button om-button-secondary">Cancel</button>
              <button type="submit" class="om-button om-button-primary">Create category</button>
            </footer>
          </form>
        </div>
      </section>
    </div>
  `);

  for (const viewport of [{ width: 393, height: 851 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(viewport);
    await expect(page.getByText("Name", { exact: true })).toBeVisible();
    await expect(page.getByText("What belongs in this category?", { exact: true })).toBeVisible();
    const sheet = page.locator(".om-category-manager");
    const body = page.locator(".om-category-manager-body");
    const footer = page.locator(".om-category-create-footer");
    await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(footer).toBeVisible();

    const layout = await page.evaluate(() => {
      const sheet = document.querySelector<HTMLElement>(".om-category-manager")!;
      const body = document.querySelector<HTMLElement>(".om-category-manager-body")!;
      const footer = document.querySelector<HTMLElement>(".om-category-create-footer")!;
      const buttons = Array.from(footer.querySelectorAll<HTMLElement>("button"));
      const sheetBox = sheet.getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      const footerStyle = getComputedStyle(footer);
      return {
        sheetBox: { left: sheetBox.left, right: sheetBox.right, width: sheetBox.width },
        footerBox: { top: footerBox.top, bottom: footerBox.bottom },
        bodyOverflowY: getComputedStyle(body).overflowY,
        createOverflowY: getComputedStyle(document.querySelector<HTMLElement>(".om-category-create")!).overflowY,
        footerPosition: footerStyle.position,
        footerPaddingBottom: Number.parseFloat(footerStyle.paddingBottom),
        buttonHeights: buttons.map((button) => button.getBoundingClientRect().height)
      };
    });
    expect(layout.sheetBox.left).toBeGreaterThanOrEqual(0);
    expect(layout.sheetBox.right).toBeLessThanOrEqual(viewport.width);
    expect(layout.sheetBox.width).toBe(Math.min(760, viewport.width - 24));
    expect(layout.sheetBox.left).toBe(viewport.width - 12 - layout.sheetBox.width);
    expect(layout.sheetBox.right).toBe(viewport.width - 12);
    expect(layout.bodyOverflowY).toBe("auto");
    expect(layout.createOverflowY).not.toBe("auto");
    expect(layout.footerPosition).toBe("sticky");
    expect(layout.footerBox.top).toBeGreaterThanOrEqual(0);
    expect(layout.footerBox.bottom).toBeLessThanOrEqual(viewport.height + 1);
    expect(layout.footerPaddingBottom).toBeGreaterThanOrEqual(12);
    expect(layout.buttonHeights.every((height) => height >= 44)).toBe(true);
    await expectNoHorizontalPageOverflow(page);
  }
});

async function expectNoHorizontalPageOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(widths.scrollWidth).toBeLessThanOrEqual(widths.clientWidth);
}

test("keeps grouped category triage-rule authoring readable at phone, tablet, and desktop widths", async ({ page }) => {
  await page.setContent(`
    <style>${css}\n.om-category-manager { animation: none !important; }</style>
    <div class="om-sheet-overlay om-category-manager-overlay">
      <section class="om-sheet om-category-manager" role="dialog" aria-labelledby="rule-title">
        <header class="om-sheet-header om-category-manager-header">
          <button class="om-icon-button" aria-label="Back">Back</button>
          <div class="om-category-manager-heading"><h2 id="rule-title">Triage rule</h2></div>
          <button class="om-icon-button" aria-label="Close">Close</button>
        </header>
        <div class="om-sheet-body om-category-manager-body">
          <form class="om-rule-detail">
            <div class="om-rule-scope-summary"><span>In Hollin</span><svg aria-hidden="true" width="16" height="16"></svg><strong>Move to Important</strong></div>
            <div class="om-rule-editor">
              <fieldset class="om-rule-group">
                <legend>All of these conditions</legend>
                <div class="om-rule-condition-row">
                  <label class="om-field"><span class="om-label">Match in</span><select class="om-input"><option>Subject</option></select></label>
                  <label class="om-field"><span class="om-label">Contains</span><input class="om-input" value="都市分析入門" /></label>
                  <label class="om-field om-rule-group-select"><span class="om-label">OR group</span><select class="om-input"><option>Group 1</option></select></label>
                  <button type="button" class="om-icon-button" aria-label="Remove condition">Remove</button>
                  <p class="om-hint">The email subject contains 都市分析入門.</p>
                </div>
                <div class="om-rule-condition-row">
                  <span class="om-rule-and-label">AND</span>
                  <label class="om-field"><span class="om-label">Match in</span><select class="om-input"><option>Body</option></select></label>
                  <label class="om-field"><span class="om-label">Contains</span><input class="om-input" value="seminar" /></label>
                  <label class="om-field om-rule-group-select"><span class="om-label">OR group</span><select class="om-input"><option>Group 1</option></select></label>
                  <button type="button" class="om-icon-button" aria-label="Remove condition 2">Remove</button>
                </div>
              </fieldset>
              <div class="om-rule-or-divider">OR</div>
              <button type="button" class="om-button om-button-secondary">Add OR group</button>
            </div>
            <button type="submit" class="om-button om-button-primary">Approve rule</button>
          </form>
        </div>
      </section>
    </div>
  `);

  for (const viewport of [{ width: 393, height: 851 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect(page.getByText("In Hollin", { exact: true })).toBeVisible();
    await expect(page.getByText("Move to Important", { exact: true })).toBeVisible();
    await expect(page.getByText("All of these conditions", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve rule" })).toBeVisible();
    const sheetBox = await page.locator(".om-category-manager").boundingBox();
    expect(sheetBox?.x).toBeGreaterThanOrEqual(0);
    expect((sheetBox?.x ?? 0) + (sheetBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    const buttonHeights = await page.locator(".om-rule-detail button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
    expect(buttonHeights.every((height) => height >= 40)).toBe(true);
    await page.getByRole("button", { name: "Approve rule" }).focus();
    await expect(page.getByRole("button", { name: "Approve rule" })).toBeFocused();
    await expectNoHorizontalPageOverflow(page);
  }
});

test("keeps all Memory destinations visible and tappable on a 320px phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.setContent(`
    <style>${css}</style>
    <section class="om-memory-shell">
      <nav class="om-memory-view-tabs" aria-label="Memory views" role="tablist">
        <button class="om-memory-view-tab om-memory-view-tab-active" role="tab" aria-selected="true"><span>Memory summary</span><span class="om-memory-view-tab-count">5</span></button>
        <button class="om-memory-view-tab" role="tab" aria-selected="false"><span>Review suggestions</span><span class="om-memory-view-tab-count">1</span></button>
        <button class="om-memory-view-tab" role="tab" aria-selected="false"><span>Change history</span><span class="om-memory-view-tab-count">18</span></button>
      </nav>
    </section>
  `);

  const layout = await page.evaluate(() => {
    const tabs = Array.from(
      document.querySelectorAll<HTMLElement>("[role=tab]"),
    );
    return {
      tabHeights: tabs.map((tab) => tab.getBoundingClientRect().height),
      tabWidths: tabs.map((tab) => tab.getBoundingClientRect().width),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });

  expect(layout.tabHeights.every((height) => height >= 54)).toBe(true);
  expect(layout.tabWidths.every((width) => width > 0)).toBe(true);
  expect(layout.scrollWidth).toBe(layout.clientWidth);
});
