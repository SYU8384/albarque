import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
import { CalendarReviewError, type CalendarReview } from "@/lib/calendar-review-client";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { UpdateCalendarColorReview } from "./UpdateCalendarColorReview";

const event = { id: "a", title: "Concert", startsAt: "2026-12-15", allDay: true, colorId: "10", canEdit: true, version: "1", location: "", notes: "" };
const reviewed: CalendarReview = {
  comparison: { kind: "color", key: "color:a", events: [event], retainedId: "a", fields: [], preserveNotes: "", warnings: [], schemeVersion: null, manualColor: false,
    suggestedCategory: "Personal & leisure", suggestedColorId: "3", matchedKeyword: "concert" },
  revision: "reviewed-digest", dismissed: false,
};
/** Renders the review against the shared in-memory transport, so no request is made. */
function setup(review: CalendarReview = reviewed) {
  const transport = createMemoryTransport({ calendarReviews: { color: { finding: review } } });
  return { transport, ...render(<ProductTransportProvider transport={transport}><UpdateCalendarColorReview id="finding" disabled={false} onComplete={complete} /></ProductTransportProvider>) };
}
const complete = vi.fn();
afterEach(() => { cleanup(); complete.mockReset(); });
const served = (transport: ReturnType<typeof setup>["transport"], op: string) => transport.calls.filter(call => call.op === op);

it("shows the match and color comparison without writing, then approves the exact revision", async () => {
  const { transport } = setup();
  const apply = await screen.findByRole("button", { name: "Apply scheme color" });
  expect(screen.getByText("Personal & leisure")).toBeVisible();
  expect(screen.getByText(/concert/)).toBeVisible();
  expect(screen.getByText("Dec 15, 2026")).toHaveAttribute("datetime", "2026-12-15");
  expect(transport.calls.map(call => call.op)).toEqual(["calendarReview.loadColor"]);
  fireEvent.click(apply);
  await waitFor(() => expect(complete).toHaveBeenCalledWith("color_applied"));
  expect(served(transport, "calendarReview.decideColor")[0].args).toEqual(["finding", "apply_color", "reviewed-digest"]);
  expect(transport.decisions.color.get("finding")).toBe("color_applied");
});
it("keeps the existing color explicitly", async () => {
  const { transport } = setup();
  fireEvent.click(await screen.findByRole("button", { name: "Keep existing color" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Existing color kept.");
  expect(served(transport, "calendarReview.decideColor")[0].args[1]).toBe("keep_color");
});
it("requires a new review after a failed or stale write", async () => {
  const { transport } = setup();
  const apply = await screen.findByRole("button", { name: "Apply scheme color" });
  transport.fail("calendarReview.decideColor", new CalendarReviewError("unavailable")); fireEvent.click(apply);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply scheme color" })).not.toBeInTheDocument();
  expect(transport.decisions.color.size).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Reload proposal" }));
  expect(await screen.findByRole("button", { name: "Apply scheme color" })).toBeEnabled();
});
it("shows that no color change is needed for an obsolete proposal", async () => {
  const { transport } = setup({ ...reviewed, revision: "", dismissed: true, resolution: "color_no_change" });
  expect(await screen.findByText("No scheme color change is needed for this event.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply scheme color" })).not.toBeInTheDocument();
  expect(transport.calls).toHaveLength(1);
});
it("allows keeping an event whose provider color needs manual editing", async () => {
  setup({ ...reviewed, comparison: { ...reviewed.comparison, events: [{ ...event, canEdit: false }] } });
  expect(await screen.findByRole("button", { name: "Apply scheme color" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Keep existing color" })).toBeEnabled();
});
