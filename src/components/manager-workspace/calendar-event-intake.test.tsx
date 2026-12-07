import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import { CalendarEventIntake } from "./calendar-event-intake";
import { calendarSchemePreset } from "@/lib/calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS } from "@/lib/google-calendar-colors";
const save = vi.fn(), fetcher = vi.fn();
const draft = { title: "Prescott seminar", startsAt: "2026-11-05T06:00:00.000Z", endsAt: "2026-11-05T07:00:00.000Z", allDay: false, location: "Room 302", notes: "", categoryId: "work-study" };
function start(existing: any[] = []) {
  return render(<NextIntlClientProvider locale="en" messages={en}><CalendarEventIntake scheme={calendarSchemePreset("simple")} eventColors={DEFAULT_GOOGLE_EVENT_COLORS} existing={existing} onSave={save} /></NextIntlClientProvider>);
}
function send(text = "Add Prescott seminar next Thursday, 3 to 4pm") {
  fireEvent.change(screen.getByLabelText("Message Mina"), { target: { value: text } }); fireEvent.keyDown(screen.getByLabelText("Message Mina"), { key: "Enter", ctrlKey: true });
}
beforeEach(() => {
  save.mockReset().mockResolvedValue(undefined); fetcher.mockReset().mockResolvedValue(new Response(JSON.stringify({ reply: "Review this event", drafts: [draft] })));
  vi.stubGlobal("fetch", fetcher);
});
it("starts with an empty calendar chat without manual-mode tabs or inference", () => {
  start(); expect(screen.getByLabelText("Message Mina")).toHaveValue("");
  expect(screen.queryByRole("tab")).not.toBeInTheDocument(); expect(fetcher).not.toHaveBeenCalled();
});
it("requires confirmation, saves the semantic type color once, and handles fast double clicks", async () => {
  start(); send(); await screen.findByText("Review this event"); expect(save).not.toHaveBeenCalled();
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ timeZone: expect.any(String), messages: [{ role: "user", content: expect.stringContaining("Prescott") }] });
  const add = screen.getByRole("button", { name: "Add event" }); fireEvent.click(add); fireEvent.click(add);
  await screen.findByText("Events added to your calendar."); expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: draft.title, colorId: "9", location: "Room 302" }));
});
it("retains context and disables saving when required details are unknown", async () => {
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ reply: "What time does it end?", drafts: [{ ...draft, endsAt: null }] })));
  start(); send(); await screen.findByText("What time does it end?"); expect(screen.getByRole("button", { name: "Add event" })).toBeDisabled();
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ reply: "Updated", drafts: [draft] }))); send("It ends at 4 pm"); await screen.findByText("Updated");
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ drafts: [{ endsAt: null }], messages: [expect.anything(), { role: "assistant", content: "What time does it end?" }, { role: "user", content: "It ends at 4 pm" }] });
});
it("shows duplicate warnings, supports type changes and manual draft edits before saving", async () => {
  start([draft]); send(); await screen.findByText("Possible duplicate");
  fireEvent.change(screen.getByLabelText("Event type"), { target: { value: "health" } });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const title = screen.getByPlaceholderText("What is this event about?"); fireEvent.change(title, { target: { value: "Doctor visit" } });
  fireEvent.click(screen.getByRole("button", { name: "Update draft" })); expect(screen.getByText("Doctor visit")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add event" })); await screen.findByText("Events added to your calendar.");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Doctor visit", colorId: "11" }));
});
it("keeps only unsaved drafts after a batch failure", async () => {
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ reply: "Two events", drafts: [draft, { ...draft, title: "Workshop" }] })));
  save.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("failed"));
  start(); send(); await screen.findByText("Two events"); fireEvent.click(screen.getByRole("button", { name: "Add 2 events" }));
  await screen.findByText("Some events were added. Review the remaining drafts before retrying.");
  expect(screen.queryByText("Prescott seminar", { selector: "h4" })).not.toBeInTheDocument(); expect(screen.getByText("Workshop")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
});
it("retains the user's request on inference failure and never attempts a save", async () => {
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: "Picture reading is unavailable." }), { status: 503 }));
  start(); send("Add this poster"); await screen.findByRole("alert");
  expect(screen.getByLabelText("Message Mina")).toHaveValue("Add this poster"); expect(save).not.toHaveBeenCalled();
});
