import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import { LandingDeskDemo, TOUR_STEP_MS } from "./landing-desk-demo";

let intersectionCallback: IntersectionObserverCallback | undefined;
let reducedMotion = false;

class MockIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) { intersectionCallback = callback; }
  disconnect() {}
  observe() {}
  unobserve() {}
  takeRecords() { return []; }
  root = null;
  rootMargin = "";
  thresholds: number[] = [];
}

const desk = enMessages.landing.desk;

function renderTour() {
  return render(<NextIntlClientProvider locale="en" messages={enMessages}><LandingDeskDemo /></NextIntlClientProvider>);
}

function setVisible(isIntersecting: boolean) {
  act(() => { intersectionCallback?.([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver); });
}

function selectedTab() {
  return screen.getAllByRole("tab").find(tab => tab.getAttribute("aria-selected") === "true");
}

describe("LandingDeskDemo", () => {
  beforeEach(() => {
    reducedMotion = false;
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: reducedMotion, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    intersectionCallback = undefined;
  });

  it("offers the four stages as tabs controlling one fictional workspace panel", () => {
    renderTour();

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map(tab => tab.textContent)).toEqual([
      `01${desk.stages.email.label}${desk.stages.email.title}`,
      `02${desk.stages.organize.label}${desk.stages.organize.title}`,
      `03${desk.stages.ask.label}${desk.stages.ask.title}`,
      `04${desk.stages.approve.label}${desk.stages.approve.title}`
    ]);
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("data-stage", "email");
    expect(panel).toHaveAttribute("aria-labelledby", tabs[0].id);
    expect(tabs[0]).toHaveAttribute("aria-controls", panel.id);
    expect(screen.getByTestId("landing-desk-fiction")).toHaveTextContent("Fictional example");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the chosen stage and its evidence when a tab is clicked", () => {
    renderTour();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(desk.stages.ask.label) }));

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("data-stage", "ask");
    expect(panel).toHaveTextContent(desk.manager.question);
    expect(panel).toHaveTextContent(desk.manager.answer);
    expect(screen.getByTestId("landing-desk-source-message")).toHaveTextContent(desk.from);
  });

  it("moves between stages with arrow, Home and End keys and keeps one tab in the tab order", () => {
    renderTour();
    const [email, organize, , approve] = screen.getAllByRole("tab");

    fireEvent.keyDown(email, { key: "ArrowRight" });
    expect(selectedTab()).toBe(organize);
    expect(organize).toHaveFocus();
    expect(screen.getAllByRole("tab").filter(tab => tab.tabIndex === 0)).toEqual([organize]);

    fireEvent.keyDown(organize, { key: "End" });
    expect(selectedTab()).toBe(approve);

    fireEvent.keyDown(approve, { key: "ArrowRight" });
    expect(selectedTab()).toBe(email);

    fireEvent.keyDown(email, { key: "ArrowLeft" });
    expect(selectedTab()).toBe(approve);
  });

  it("advances on its own only while visible, and the pause button stops it", () => {
    renderTour();

    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS * 2); });
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "email");

    setVisible(true);
    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS); });
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "organize");

    fireEvent.click(screen.getByRole("button", { name: desk.tour.pause }));
    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS * 3); });
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "organize");
    expect(screen.getByRole("button", { name: desk.tour.play })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: desk.tour.play }));
    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS); });
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "ask");

    setVisible(false);
    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS * 3); });
    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "ask");
  });

  it("stops advancing once the visitor picks a stage", () => {
    renderTour();
    setVisible(true);

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(desk.stages.approve.label) }));
    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS * 3); });

    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "approve");
    expect(screen.getByRole("button", { name: desk.tour.play })).toBeInTheDocument();
  });

  it("never advances or offers playback when reduced motion is requested", () => {
    reducedMotion = true;
    renderTour();
    setVisible(true);

    act(() => { vi.advanceTimersByTime(TOUR_STEP_MS * 3); });

    expect(screen.getByRole("tabpanel")).toHaveAttribute("data-stage", "email");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector(".landing-tour-progress")).not.toBeInTheDocument();
  });
});
