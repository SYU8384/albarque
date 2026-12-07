import React from "react";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getTranslationsMock = vi.fn();

vi.mock("next-intl/server", () => ({
  getTranslations: getTranslationsMock
}));

vi.mock("@/lib/host-routing", () => ({
  getAlbarqueAppOrigin: () => "https://app.albarque.com"
}));

vi.mock("next/font/local", () => ({
  default: () => ({ className: "fraunces", variable: "font-landing-serif" })
}));

vi.mock("./landing-hero-visual", () => ({
  LandingHeroVisual: () => <figure data-testid="landing-hero-visual" />
}));

vi.mock("./landing-desk-demo", () => ({
  LandingDeskDemo: () => <div data-testid="landing-desk-demo" />
}));

vi.mock("./landing-request-access-form", () => ({
  LandingRequestAccessForm: () => <div />
}));

vi.mock("./landing-language-switcher", () => ({
  LandingLanguageSwitcher: ({ className }: { className?: string }) => <div data-testid="landing-language-switcher" className={className} />
}));

describe("LandingPage", () => {
  beforeEach(() => {
    getTranslationsMock.mockResolvedValue((key: string) => key);
  });

  it("offers public documentation, support, privacy, and terms links", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());
    const footer = within(screen.getByRole("contentinfo"));

    expect(footer.getByRole("link", { name: "nav.links.docs" })).toHaveAttribute("href", "https://docs.albarque.com/en/");
    expect(footer.getByRole("link", { name: "footer.support" })).toHaveAttribute("href", "mailto:support@albarque.com");
    expect(footer.getByRole("link", { name: "footer.privacy" })).toHaveAttribute("href", "/privacy");
    expect(footer.getByRole("link", { name: "footer.terms" })).toHaveAttribute("href", "/terms");
    expect(footer.getByRole("link", { name: "footer.security" })).toHaveAttribute("href", "/security");
    expect(footer.queryByRole("link", { name: "footer.windowsDownload" })).toBeNull();
  });

  it("keeps both staging sign-in links on the current host", async () => {
    const { LandingPage } = await import("./landing-page");
    render(await LandingPage({ signInOnCurrentHost: true }));
    const links = screen.getAllByRole("link", { name: "nav.signIn" });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute("href", "/login");
  });

  it("places the How it works tour directly after the dark hero band", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());

    const hero = screen.getByRole("heading", { name: "hero.title" }).closest("section");
    const deskScene = screen.getByTestId("landing-desk-demo").closest("section");
    const band = hero?.parentElement;

    expect(hero).toHaveClass("landing-hero");
    expect(band).toHaveClass("landing-top");
    expect(band?.querySelector("header")).toHaveClass("landing-nav");
    expect(band?.nextElementSibling).toBe(deskScene);
    expect(deskScene).toHaveClass("landing-section", "landing-how");
    expect(deskScene).toHaveAttribute("id", "how-it-works");
    expect(deskScene).toContainElement(screen.getByRole("complementary", { name: "identity.label" }));
    expect(hero).not.toContainElement(screen.getByTestId("landing-desk-demo"));
  });

  it("shows the product visual beside the headline and the operating contract below both", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());

    const hero = screen.getByRole("heading", { name: "hero.title" }).closest("section");
    const visual = screen.getByTestId("landing-hero-visual");
    const contract = screen.getByRole("complementary", { name: "contract.label" });

    expect(hero).toContainElement(visual);
    expect(visual.previousElementSibling).toHaveClass("landing-hero-copy");
    expect(visual.nextElementSibling).toBe(contract);
    expect(screen.getByRole("main")).toHaveClass("landing-shell", "landing-home", "font-landing-serif");
  });

  it("links the header to each page section and the public docs", async () => {
    const { LandingPage } = await import("./landing-page");

    const { container } = render(await LandingPage());

    const nav = screen.getByRole("navigation", { name: "nav.label" });
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map(link => [link.textContent, link.getAttribute("href")])).toEqual([
      ["nav.links.howItWorks", "#how-it-works"],
      ["nav.links.features", "#features"],
      ["nav.links.trust", "#trust"],
      ["nav.links.docs", "https://docs.albarque.com/en/"]
    ]);
    const sectionOrder = Array.from(container.querySelectorAll("main > section[id]")).map(section => section.id);
    expect(sectionOrder).toEqual(["how-it-works", "features", "trust", "request-access"]);
  });

  it("lists six features without install links", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());

    const grid = screen.getByRole("heading", { name: "capabilities.title" }).closest("section")!;
    const cards = Array.from(grid.querySelectorAll("li.landing-feature-card"));
    expect(cards.map(card => card.getAttribute("data-feature"))).toEqual(["catchUp", "organize", "ask", "updates", "calendar", "platforms"]);
    cards.forEach(card => expect(card.querySelector("h3")?.textContent).toBe(`capabilities.items.${card.getAttribute("data-feature")}.title`));
    const linkedCards = cards.filter(card => card.querySelector("a"));
    expect(linkedCards).toEqual([]);
  });

  it("states four safeguards and links to the security and privacy pages", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());

    const trust = screen.getByRole("heading", { name: "trust.title" }).closest("section")!;
    expect(trust).toHaveAttribute("id", "trust");
    expect(Array.from(trust.querySelectorAll("li h3")).map(heading => heading.textContent)).toEqual([
      "trust.items.approval.title",
      "trust.items.readOnly.title",
      "trust.items.learning.title",
      "trust.items.isolation.title"
    ]);
    expect(Array.from(trust.querySelectorAll(".landing-trust-links a")).map(link => link.getAttribute("href"))).toEqual(["/security", "/privacy"]);
  });

  it("offers the language switcher in the header and footer", async () => {
    const { LandingPage } = await import("./landing-page");

    render(await LandingPage());

    const [headerSwitcher, footerSwitcher] = screen.getAllByTestId("landing-language-switcher");
    expect(headerSwitcher.closest("header")).toHaveClass("landing-nav");
    expect(footerSwitcher.closest("footer")).toHaveClass("landing-footer");
  });
});
