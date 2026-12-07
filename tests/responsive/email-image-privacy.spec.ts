import { test, expect } from "@playwright/test";
import { sanitizeEmailHtmlBody } from "../../src/lib/email-html-sanitizer";

test("hidden images make no tracker requests while mapped inline images and explicit opt-in still work", async ({ page }) => {
  const trackerRequests: string[] = [];
  const inlineRequests: string[] = [];
  const pixel = Buffer.from("R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=", "base64");
  await page.route("https://tracker.example/**", route => {
    trackerRequests.push(route.request().url());
    return route.fulfill({ contentType: "image/gif", body: pixel });
  });
  await page.route("https://mail.fixture/api/**", route => {
    inlineRequests.push(route.request().url());
    return route.fulfill({ contentType: "image/gif", body: pixel });
  });
  const source = '<img src="//tracker.example/plain"><img src="&#x2f;&#x2f;tracker.example/encoded"><img src="https&#58;//tracker.example/scheme"><img src="cid:logo">';
  const hidden = sanitizeEmailHtmlBody(source, { allowRemoteImages: false, inlineImageUrls: { logo: "/api/inline/logo" } });
  await page.route("https://mail.fixture/", route => route.fulfill({ contentType: "text/html", body: hidden.html }));
  await page.goto("https://mail.fixture/");
  await page.waitForLoadState("networkidle");
  expect(hidden.blockedRemoteImageCount).toBe(3);
  expect(trackerRequests).toEqual([]);
  expect(inlineRequests).toHaveLength(1);
  const allowed = sanitizeEmailHtmlBody('<img src="https://tracker.example/opt-in">', { allowRemoteImages: true });
  await Promise.all([
    page.waitForRequest("https://tracker.example/opt-in"),
    page.setContent(allowed.html),
  ]);
  expect(trackerRequests).toEqual(["https://tracker.example/opt-in"]);
});
