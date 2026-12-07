import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.hoisted(() =>
  vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  })
);

vi.mock("next/navigation", () => ({
  redirect: redirectMock
}));

// The locale home renders the landing page, whose font loader only exists in a Next.js build.
vi.mock("next/font/local", () => ({
  default: () => ({ className: "fraunces", variable: "font-landing-serif" })
}));

const legacyRoutes = [
  ["chat", () => import("./[locale]/(app)/chat/page"), "/manager"],
  ["notes", () => import("./[locale]/(app)/notes/page"), "/knowledge?view=notes"],
  ["plans", () => import("./[locale]/(app)/plans/page"), "/projects"],
  ["people", () => import("./[locale]/(app)/people/page"), "/relationships"],

  ["opportunities", () => import("./[locale]/(app)/opportunities/page"), "/projects"],
  ["tasks", () => import("./[locale]/(app)/tasks/page"), "/projects"],
  ["summaries", () => import("./[locale]/(app)/summaries/page"), "/inbox"]
] as const;

describe("legacy managed-workspace route redirects", () => {
  it("keeps Calendar on the shared host", async () => {
    const page = await import("./[locale]/(app)/calendar/page");
    expect(page.default()).toBeNull();
  });
  it("lets the shared host resolve legacy approval item links",async()=>{const page=await import("./[locale]/(app)/approvals/page");expect(page.default()).toBeNull();const review=await import("./[locale]/(app)/review/page");expect(review.default()).toBeNull();});
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    redirectMock.mockClear();
  });

  for (const [name, loadPage, target] of legacyRoutes) {
    it(`redirects /${name}`, async () => {
      const page = await loadPage();

      expect(() => page.default()).toThrow(`NEXT_REDIRECT:${target}`);
      expect(redirectMock).toHaveBeenCalledWith(target);
    });
  }

  it.each([
    ["projects", "/projects"],
    ["opportunities", "/projects"],
    ["tasks", "/projects"],
    ["notes", "/knowledge?view=notes"],
    ["calendar", "/calendar?date=2026-10-23&itemId=event-1"],
  ])("redirects legacy Work %s on a direct visit", async (view, target) => {
    const page = await import("./[locale]/(app)/work/page");
    await expect(page.default({searchParams:Promise.resolve({view,legacy:"1",date:"2026-10-23",itemId:"event-1"})})).rejects.toThrow(`NEXT_REDIRECT:${target}`);
  });

  it("preserves alpha invite redemption parameters on the locale home redirect", async () => {
    const page = await import("./[locale]/page");

    await expect(
      page.default({
        searchParams: Promise.resolve({
          invite: "invite_token",
          email: "Invited+Test@Example.com"
        })
      })
    ).rejects.toThrow("NEXT_REDIRECT:/today?invite=invite_token&email=Invited%2BTest%40Example.com");
    expect(redirectMock).toHaveBeenCalledWith("/today?invite=invite_token&email=Invited%2BTest%40Example.com");
  });
});
