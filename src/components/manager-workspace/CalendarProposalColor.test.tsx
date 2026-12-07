import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { CalendarProposalColor } from "./CalendarProposalColor";
import { calendarSchemePreset } from "@/lib/calendar-scheme";
const wrap = (title: string) => <NextIntlClientProvider locale="en" messages={{}}><CalendarProposalColor title={title} /></NextIntlClientProvider>;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("calendar proposal color", () => {
 it("loads saved rules and recalculates color as the draft title changes", async () => {
  const scheme = calendarSchemePreset("simple"); scheme.categories[0].name = "Academic work"; scheme.categories[0].colorId = "3";
  const request = vi.fn(async () => new Response(JSON.stringify({ scheme })));
  vi.stubGlobal("fetch", request);
  const view = render(wrap("Research meeting"));
  expect(screen.getByRole("status")).toHaveTextContent("Loading calendar color");
  expect(await screen.findByText("Academic work")).toBeVisible();
  expect(screen.getByLabelText("Calendar color")).toHaveTextContent("Grape");
  expect(screen.getByLabelText("Calendar color").querySelector(".om-calendar-color-dot")).toHaveStyle({ backgroundColor: "#8e24aa" });
  view.rerender(wrap("Unknown xyz"));
  expect(screen.getByLabelText("Calendar color")).toHaveTextContent("Default · Basil");
  expect(request).toHaveBeenCalledTimes(1);
 });
 it("shows failure and retries without substituting a misleading default scheme", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 500 })).mockResolvedValueOnce(new Response(JSON.stringify({ scheme: calendarSchemePreset("simple") })));
  vi.stubGlobal("fetch", request); render(wrap("Research"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load calendar color");
  expect(screen.queryByText("Work & study")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Work & study")).toBeVisible();
 });
});
