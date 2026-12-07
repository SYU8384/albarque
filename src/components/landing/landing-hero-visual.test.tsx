import React from "react";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";

const getTranslationsMock = vi.fn();

vi.mock("next-intl/server", () => ({
  getTranslations: getTranslationsMock
}));

function lookup(messages: Record<string, unknown>, namespace: string) {
  return (key: string) => {
    const value = `${namespace}.${key}`.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
    if (typeof value !== "string") throw new Error(`missing message ${namespace}.${key}`);
    return value;
  };
}

describe("LandingHeroVisual", () => {
  beforeEach(() => {
    getTranslationsMock.mockImplementation(async (namespace: string) => lookup(enMessages as Record<string, unknown>, namespace));
  });

  it("exposes one accessible description instead of the decorative card text", async () => {
    const { LandingHeroVisual } = await import("./landing-hero-visual");

    render(await LandingHeroVisual());

    const visual = screen.getByRole("img", { name: enMessages.landing.desk.previewLabel });
    expect(within(visual).queryByRole("listitem")).toBeNull();
    expect(visual.querySelectorAll(".landing-hero-card")).toHaveLength(3);
    visual.querySelectorAll(".landing-hero-card").forEach(card => expect(card).toHaveAttribute("aria-hidden", "true"));
  });

  it("shows the fictional email, the Manager answer and the prepared work awaiting approval", async () => {
    const { LandingHeroVisual } = await import("./landing-hero-visual");
    const desk = enMessages.landing.desk;

    const { container } = render(await LandingHeroVisual());

    const text = container.textContent ?? "";
    for (const expected of [desk.from, desk.subject, desk.manager.question, desk.manager.answer, desk.actions.reply, desk.actions.task, desk.actions.calendar, desk.records.calendar.value, desk.stages.approve.decision]) {
      expect(text).toContain(expected);
    }
    expect(getTranslationsMock).toHaveBeenCalledWith("landing.desk");
  });
});
