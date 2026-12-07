import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("next-intl", () => ({ useLocale: () => "en", useTranslations: () => ((key: string) => key) }));
import { CalendarReviewError, type PreparedMerge } from "@/lib/calendar-review-client";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { UpdateCalendarComparison } from "./UpdateCalendarComparison";
const comparison = {
 key: "duplicate:a|b", retainedId: "a", fields: [], preserveNotes: "Seat details\n\nOriginal receipt", schemeVersion: "v1", manualColor: true,
 suggestedCategory: "Personal & leisure", suggestedColorId: "3", warnings: ["estimated_end", "different_reminders"], events: [
  { id: "a", title: "Jason Mraz concert", startsAt: "2026-11-10T19:00:00+09:00", endsAt: "2026-11-10T21:30:00+09:00", allDay: false, location: "Tokyo Garden Theater", notes: "Estimated finish", colorId: "10", manualColor: true, canEdit: true, canDelete: true },
  { id: "b", title: "Jason Mraz", startsAt: "2026-11-10", endsAt: "2026-11-11", allDay: true, location: "Tokyo Garden Theater", notes: "Original receipt", canEdit: false, canDelete: true },
 ]
};
const preview = { title: "Jason Mraz concert", retainedId: "a", startsAt: comparison.events[0].startsAt, endsAt: comparison.events[0].endsAt, allDay: false, location: "Tokyo Garden Theater", details: [{ kind: "seat", text: "SS Reserve", sourceId: "a", quote: "SS Reserve" }], notes: comparison.preserveNotes, links: ["https://tickets.example.invalid/source"], reminders: { minutes: 30 }, estimatedEnd: true, removedIds: ["b"] };
/** The fixtures are partial on purpose (only what this surface shows); the transport type is what the product's route returns. */
const reviewed = { comparison, preview, revision: "v1", previewKey: "prepared-preview", previewRevision: "preview-digest", dismissed: false } as unknown as PreparedMerge;
afterEach(() => { cleanup(); });
/** The surface against the shared in-memory transport, which holds the finding the route would. */
function mount(props: Partial<React.ComponentProps<typeof UpdateCalendarComparison>> = {}, merge: PreparedMerge = reviewed) {
 const transport = createMemoryTransport({ calendarReviews: { merge: { f: merge } } });
 const view = render(<ProductTransportProvider transport={transport}><UpdateCalendarComparison id="f" disabled={false} onAsk={() => {}} {...props} /></ProductTransportProvider>);
 return { transport, view };
}
const decided = (transport: ReturnType<typeof mount>["transport"]) => transport.callsOf("calendarReview.decideMerge");
const prepared = (transport: ReturnType<typeof mount>["transport"]) => transport.callsOf("calendarReview.prepareMerge");
const apply = () => screen.getByRole("button", { name: "Combine into one event" });
it("only prepares a preview on mount and confirms its exact reminders and revision before cleanup", async () => {
 const complete = vi.fn(); const { transport } = mount({ onComplete: complete });
 expect(await screen.findByRole("heading", { name: "Jason Mraz concert" })).toBeVisible();
 expect(prepared(transport).map(call => call.args.slice(0, 2))).toEqual([["f", "en"]]);
 expect(within(screen.getByRole("article")).getByText("Estimated finish")).toBeVisible();
 expect(screen.getByText("30 minutes before")).toBeVisible();
 expect(screen.getByText("SS Reserve")).toBeVisible();
 expect(screen.getByRole("link", { name: "Tickets and original email" })).toHaveAttribute("href", preview.links[0]);
 expect(screen.getByText("Seat details", { exact: false })).not.toBeVisible();
 await userEvent.click(screen.getByText("Review originals and saved details"));
 expect(screen.getByText("Notes to save")).toBeVisible();
 for (const summary of screen.getAllByText("Original notes", { exact: true })) expect(summary).toBeVisible();
 expect(screen.getByText("Existing colors stay. The preview includes the reminder setting that will be saved.")).toBeVisible();
 expect(decided(transport)).toHaveLength(0);
 await userEvent.click(apply());
 expect(decided(transport)).toHaveLength(1);
 expect(decided(transport)[0].args.slice(0, 2)).toEqual(["f", "apply"]);
 expect(decided(transport)[0].args[2]).toMatchObject({ revision: "v1", previewKey: "prepared-preview", previewRevision: "preview-digest" });
 expect(await screen.findByRole("status")).toHaveTextContent("Combined into one event.");
 expect(complete).toHaveBeenCalledExactlyOnceWith("completed");
});
it("revision requests use the manager conversation without applying cleanup", async () => {
 const ask = vi.fn(); const { transport } = mount({ onAsk: ask });
 await userEvent.click(await screen.findByRole("button", { name: "Revise" }));
 expect(ask).toHaveBeenCalledExactlyOnceWith("Please revise the proposed combined event. I want to change: ");
 expect(prepared(transport)).toHaveLength(1); expect(decided(transport)).toHaveLength(0);
});
it("preserves private Google labels and existing colors without authorizing recoloring", async () => {
 const { transport } = mount({}, { ...reviewed, comparison: { ...comparison, events: [{ ...comparison.events[0], privateLabelId: "private-label" }, comparison.events[1]] } } as unknown as PreparedMerge);
 await screen.findByRole("button", { name: "Revise" });
 expect(screen.queryByRole("checkbox")).toBeNull();
 await userEvent.click(apply());
 // The route body (retained event, no recoloring, no colour or label ids) is asserted on the HTTP adapter in calendar-review-client.test.ts.
 expect(decided(transport)).toHaveLength(1);
 expect(decided(transport)[0].args[2]).toMatchObject({ preview: { retainedId: "a" } });
 expect(transport.decisions.merge.get("f")).toBe("completed");
});
it("aborts a pending preparation on unmount without issuing a cleanup request", async () => {
 const transport = createMemoryTransport({ calendarReviews: { merge: { f: reviewed } } });
 transport.hold("calendarReview.prepareMerge");
 const view = render(<ProductTransportProvider transport={transport}><UpdateCalendarComparison id="f" disabled={false} onAsk={() => {}} /></ProductTransportProvider>);
 const signal = transport.callsOf("calendarReview.prepareMerge")[0].args[2] as AbortSignal;
 expect(screen.queryByRole("button", { name: "Combine into one event" })).toBeNull();
 view.unmount(); expect(signal.aborted).toBe(true);
 expect(transport.callsOf("calendarReview.decideMerge")).toHaveLength(0);
});
it("retries failed preparation without changing events or claiming completion", async () => {
 const transport = createMemoryTransport({ calendarReviews: { merge: { f: reviewed } } });
 transport.fail("calendarReview.prepareMerge", new Error("offline"));
 render(<ProductTransportProvider transport={transport}><UpdateCalendarComparison id="f" disabled={false} onAsk={() => {}} /></ProductTransportProvider>);
 expect(await screen.findByRole("alert")).toHaveTextContent("your events are unchanged");
 expect(screen.queryByRole("button", { name: "Combine into one event" })).toBeNull();
 await userEvent.click(screen.getByRole("button", { name: "Prepare preview again" }));
 await screen.findByRole("button", { name: "Revise" });
 expect(transport.callsOf("calendarReview.prepareMerge")).toHaveLength(2);
 expect(transport.callsOf("calendarReview.decideMerge")).toHaveLength(0);
});
it("rejects a stale confirmation and requires a fresh preview before a new explicit confirmation", async () => {
 const complete = vi.fn(); const { transport } = mount({ onComplete: complete });
 transport.respond("calendarReview.decideMerge", () => Promise.reject(new CalendarReviewError("changed")));
 await screen.findByRole("button", { name: "Revise" });
 await userEvent.click(apply()); expect(await screen.findByRole("alert")).toHaveTextContent("The events changed");
 expect(complete).not.toHaveBeenCalled(); expect(prepared(transport)).toHaveLength(1); expect(decided(transport)).toHaveLength(1);
 transport.respond("calendarReview.prepareMerge", () => ({ review: { ...reviewed, revision: "v2", previewRevision: "new-digest" } }), { once: true });
 await userEvent.click(screen.getByRole("button", { name: "Prepare preview again" }));
 await screen.findByRole("button", { name: "Revise" });
 expect(prepared(transport)).toHaveLength(2);
 await userEvent.click(apply()); expect(decided(transport)[1].args[2]).toMatchObject({ revision: "v2", previewRevision: "new-digest" });
 expect(complete).not.toHaveBeenCalled();
});
it.each(["read-only retained event", "undeletable extra", "conflicting seating"])("does not authorize cleanup with %s", async reason => {
 const { transport } = mount({}, { ...reviewed,
  comparison: { ...comparison, events: comparison.events.map((event, index) => ({ ...event, ...(reason === "read-only retained event" && index === 0 ? { canEdit: false } : {}), ...(reason === "undeletable extra" && index === 1 ? { canDelete: false } : {}) })) },
  preview: { ...preview, conflictingSeating: reason === "conflicting seating" }
 } as unknown as PreparedMerge);
 await screen.findByRole("button", { name: "Revise" }); expect(apply()).toBeDisabled();
 await userEvent.click(apply()); expect(prepared(transport)).toHaveLength(1); expect(decided(transport)).toHaveLength(0);
});
it("admits only one cleanup request while confirmation is pending", async () => {
 const { transport } = mount();
 const write = transport.hold("calendarReview.decideMerge");
 await screen.findByRole("button", { name: "Revise" });
 await userEvent.dblClick(apply());
 await waitFor(() => expect(write.waiting).toBe(1));
 expect(decided(transport)).toHaveLength(1);
 expect(apply()).toBeDisabled(); await act(async () => write.release());
 expect(await screen.findByRole("status")).toHaveTextContent("Combined into one event.");
});
it("keeps both events only after an explicit decision and reports that outcome", async () => {
 const complete = vi.fn(); const { transport } = mount({ onComplete: complete });
 await userEvent.click(await screen.findByRole("button", { name: "Keep both" }));
 expect(decided(transport)[0].args.slice(0, 2)).toEqual(["f", "keep_both"]);
 expect(await screen.findByRole("status")).toHaveTextContent("Both events will stay.");
 expect(complete).toHaveBeenCalledExactlyOnceWith("kept_both");
});
