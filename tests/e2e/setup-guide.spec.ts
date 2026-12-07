import { test, expect, type Page } from "@playwright/test";

const TEST_EMAIL = "e2e_setup_guide@albarque.com";
const TEST_PASSWORD = process.env.ALBARQUE_E2E_SETUP_PASSWORD;

async function signUpOrIn(page: Page): Promise<void> {
  if (!TEST_PASSWORD) {
    throw new Error("Set ALBARQUE_E2E_SETUP_PASSWORD for the setup-guide test account.");
  }

  await page.goto("/api/auth/sign-out", { waitUntil: "domcontentloaded" }).catch(() => undefined);

  await page.goto("/");
  // If the form is in "sign_in" mode, switch to "sign_up".
  const needAccountBtn = page.getByRole("button", { name: /need an alpha account/i });
  if (await needAccountBtn.isVisible().catch(() => false)) {
    await needAccountBtn.click();
  }
  // Now the submit button should say "Create account".
  const createBtn = page.getByRole("button", { name: /create account/i });
  if (await createBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await page.getByLabel(/email/i).first().fill(TEST_EMAIL);
    await page.getByLabel(/password/i).first().fill(TEST_PASSWORD);
    await createBtn.click();
  } else {
    // User already exists; just sign in.
    await page.getByLabel(/email/i).first().fill(TEST_EMAIL);
    await page.getByLabel(/password/i).first().fill(TEST_PASSWORD);
    const signInBtn = page.getByRole("button", { name: /sign in/i }).first();
    if (await signInBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await signInBtn.click();
    }
  }

  // Wait for either the Setup guide button (workspace loaded) or an error.
  await Promise.race([
    page.getByRole("button", { name: /open setup guide/i }).waitFor({ state: "visible", timeout: 60_000 }),
    page.getByText(/not on the .* allowlist|invalid login|already registered/i).waitFor({ state: "visible", timeout: 60_000 }).catch(() => undefined)
  ]).catch(() => undefined);
}

test.describe("Setup guide button visibility", () => {
  test("stays in the viewport after clicking the 'connect your email' todo", async ({ page }) => {
    test.setTimeout(120_000);
    await signUpOrIn(page);
    // The workspace should load.
    const setupButton = page.getByRole("button", { name: /open setup guide/i });
    await setupButton.waitFor({ state: "visible", timeout: 60_000 });
    const initialBox = await setupButton.boundingBox();
    expect(initialBox).not.toBeNull();

    const viewport = page.viewportSize();
    console.log("[DEBUG] initial setup button rect:", initialBox, "viewport:", viewport);

    // 2. Click the 'Connect your email' todo in the Setup guide card.
    const todo = page.getByRole("button", { name: /connect your email/i }).first();
    await todo.click();

    // 3. Wait for the MINA message bubble to appear in the chat.
    // Match the assistant message body — it always starts with the agent name
    // and contains "here".
    await page.locator("article.message p").filter({ hasText: /here\b/i }).first().waitFor({ state: "visible", timeout: 15_000 });

    // 4. The user said: 'after a few seconds without me doing anything, the button disappears'.
    // Wait 10 seconds without doing anything.
    await page.waitForTimeout(10_000);

    // 5. Now assert the button is still in the viewport.
    const finalBox = await setupButton.boundingBox();
    console.log("[DEBUG] final setup button rect (no scroll):", finalBox, "viewport:", viewport);

    expect(finalBox, "Setup guide button should still have a bounding box").not.toBeNull();
    if (finalBox && viewport) {
      // The button must be at least partially visible in the viewport.
      const inViewport =
        finalBox.x < viewport.width &&
        finalBox.x + finalBox.width > 0 &&
        finalBox.y < viewport.height &&
        finalBox.y + finalBox.height > 0;
      console.log("[DEBUG] button in viewport (no scroll):", inViewport);
      expect(inViewport, "Setup guide button must remain in the viewport").toBe(true);
    }

    // 6. Now scroll the page to the bottom (or chat thread to bottom) and
    //    verify the button is STILL in the viewport. The user reported
    //    it 'disappears after a few seconds' — likely because they were
    //    reading the MINA message and the page had scrolled past the
    //    chat header.
    // First, find the chat thread and scroll it to the bottom.
    const chatThread = page.locator(".chat-thread").first();
    if (await chatThread.isVisible().catch(() => false)) {
      await chatThread.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
    }
    // Also try scrolling the page itself.
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
    });
    await page.waitForTimeout(500);

    const scrolledBox = await setupButton.boundingBox();
    console.log("[DEBUG] final setup button rect (after scroll):", scrolledBox, "viewport:", viewport);

    if (scrolledBox && viewport) {
      const stillInViewport =
        scrolledBox.x < viewport.width &&
        scrolledBox.x + scrolledBox.width > 0 &&
        scrolledBox.y < viewport.height &&
        scrolledBox.y + scrolledBox.height > 0;
      console.log("[DEBUG] button in viewport (after scroll):", stillInViewport);
      expect(stillInViewport, "Setup guide button must remain in the viewport after scroll").toBe(true);
    }
  });
});
