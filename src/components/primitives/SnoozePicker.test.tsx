import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import type { SnoozeChoice } from "@/lib/snooze";
import { SnoozeDialog, SnoozePicker } from "./SnoozePicker";

function Picker() {
  const [choice, setChoice] = useState<SnoozeChoice>("tomorrow");
  const [custom, setCustom] = useState("");
  return <SnoozePicker choice={choice} customTime={custom} onChoiceChange={setChoice} onCustomTimeChange={setCustom} />;
}

it("offers the shared presets and a bounded custom time", () => {
  render(<NextIntlClientProvider locale="en" messages={en}><Picker /></NextIntlClientProvider>);
  const select = screen.getByRole("combobox", { name: "Snooze until" });
  expect(Array.from((select as HTMLSelectElement).options).map((option) => option.text))
    .toEqual(["Later today", "Tomorrow 09:00", "Next Monday 09:00", "Choose date and time"]);
  expect(screen.queryByLabelText("Snooze date and time")).not.toBeInTheDocument();
  fireEvent.change(select, { target: { value: "custom" } });
  const input = screen.getByLabelText("Snooze date and time");
  expect(input).toHaveAttribute("type", "datetime-local");
  expect(input.getAttribute("min")).toBeTruthy();
  expect(input.getAttribute("max")! > input.getAttribute("min")!).toBe(true);
});

it("returns the chosen time and refuses an empty custom time", () => {
  const onSnooze = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><SnoozeDialog open onSnooze={onSnooze} onClose={vi.fn()} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Snooze" }));
  expect(onSnooze).toHaveBeenCalledOnce();
  expect(Date.parse(onSnooze.mock.calls[0][0])).toBeGreaterThan(Date.now());
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "custom" } });
  fireEvent.click(screen.getByRole("button", { name: "Snooze" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a time within the next year.");
  expect(onSnooze).toHaveBeenCalledOnce();
});

it("has every snooze string in each supported language", () => {
  const keys = (value: object, prefix = ""): string[] => Object.entries(value).flatMap(([key, child]) =>
    typeof child === "object" && child ? keys(child, `${prefix}${key}.`) : [`${prefix}${key}`]);
  expect(keys(ja.snooze).sort()).toEqual(keys(en.snooze).sort());
  expect(keys(zh.snooze).sort()).toEqual(keys(en.snooze).sort());
});
