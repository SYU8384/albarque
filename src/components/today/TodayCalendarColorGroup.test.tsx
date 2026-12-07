import { expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CalendarReviewError, type CalendarReview } from "@/lib/calendar-review-client";
import { onChange } from "@/lib/change-events";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import type { ChatMessage } from "@/lib/types";
import { TodayCalendarColorGroup } from "./TodayCalendarColorGroup";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
const messages = ["first", "second"].map(id => ({ id, role:"assistant", body:"", updateFinding:{id,summary:"",significance:"",nextStep:"",urgent:false,sources:[]} })) as ChatMessage[];
const review = (id:string): CalendarReview => ({revision:`revision-${id}`,dismissed:false,comparison:{kind:"color",key:"color:"+id,retainedId:id,fields:[],preserveNotes:"",warnings:[],schemeVersion:null,manualColor:false,events:[{id,title:`Seminar ${id}`,startsAt:"2026-12-01T10:40:00+09:00",allDay:false,canEdit:true,displayColorName:"Brown",displayColor:"#ac725e",version:"1",location:"",notes:""}],suggestedColorId:"9",suggestedColorName:"Blueberry",suggestedCategory:"Work & study",matchedKeyword:"seminar"}});
const both = { first: review("first"), second: review("second") };
const onDone = vi.fn();
/** The group against the shared in-memory transport, whose seeded reviews stand in for the route. */
function mount(ui: React.ReactElement, color: Record<string, CalendarReview> = both) {
  const transport = createMemoryTransport({ calendarReviews: { color } });
  const view = render(<ProductTransportProvider transport={transport}>{ui}</ProductTransportProvider>);
  const rerender = (next: React.ReactElement) => view.rerender(<ProductTransportProvider transport={transport}>{next}</ProductTransportProvider>);
  return { transport, rerender };
}
const decisions = (transport: ReturnType<typeof mount>["transport"]) => transport.callsOf("calendarReview.decideColor");
const savedPreview = () => ({ ...messages[0], updateFinding: { ...messages[0].updateFinding!, calendarComparison: review("first").comparison } }) as ChatMessage;

it("shows every event and sends only selected decisions with their reviewed revisions", async () => {
 const { transport } = mount(<TodayCalendarColorGroup messages={messages}/>);
 expect(await screen.findAllByText(/Current: Brown/)).toHaveLength(2);
 expect(screen.getAllByText(/Suggested: Blueberry/)).toHaveLength(2);
 expect(screen.getAllByText(/Current: Brown/)[0].querySelector(".om-color-group-swatch")).toHaveStyle({backgroundColor:"#ac725e"});
 expect(screen.getAllByText(/Suggested: Blueberry/)[0].querySelector(".om-color-group-swatch")).toHaveStyle({backgroundColor:"#3f51b5"});
 expect(screen.getAllByText(/Work & study/)).toHaveLength(2);
 await userEvent.click(screen.getByRole("checkbox", {name:/Seminar first/}));
 await userEvent.click(screen.getByRole("button", {name:"Apply to selected events"}));
 await waitFor(() => expect(decisions(transport)).toHaveLength(1));
 expect(decisions(transport)[0].args).toEqual(["first","apply_color","revision-first"]);
 expect(await screen.findByText("Color applied.")).toBeVisible();
 expect(screen.getByRole("checkbox", {name:/Seminar second/})).not.toBeChecked();
});
it("excludes a proposal that no longer needs a change from group selection", async () => {
 mount(<TodayCalendarColorGroup messages={messages}/>, { first: { ...review("first"), revision: "", dismissed: true, resolution: "color_no_change" }, second: review("second") });
 expect(await screen.findByText("No scheme color change is needed for this event.")).toBeVisible();
 expect(screen.queryByRole("checkbox", { name: /Seminar first/ })).not.toBeInTheDocument();
 expect(await screen.findByRole("checkbox", { name: /Seminar second/ })).toBeEnabled();
 expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("does not automatically retry an uncertain provider result", async () => {
 const { transport } = mount(<TodayCalendarColorGroup messages={[messages[0]]}/>);
 transport.respond("calendarReview.decideColor", () => Promise.reject(new Error("lost response")));
 await userEvent.click(await screen.findByRole("checkbox", {name:/Seminar first/}));
 await userEvent.click(screen.getByRole("button", {name:"Apply to selected events"}));
 expect(await screen.findByText(/Result unconfirmed/)).toBeVisible();
 expect(screen.getByRole("checkbox", {name:/Seminar first/})).toBeDisabled();
 expect(decisions(transport)).toHaveLength(1);
});

it("shows each verified event without waiting for a slower review", async () => {
 const transport = createMemoryTransport({ calendarReviews: { color: both } });
 const slow = transport.hold("calendarReview.loadColor", (id: string) => id === "second");
 render(<ProductTransportProvider transport={transport}><TodayCalendarColorGroup messages={messages}/></ProductTransportProvider>);
 expect(await screen.findByRole("checkbox", { name: /Seminar first/ })).toBeEnabled();
 expect(screen.queryByRole("checkbox", { name: /Seminar second/ })).not.toBeInTheDocument();
 await waitFor(() => expect(slow.waiting).toBe(1));
 slow.release();
 expect(await screen.findByRole("checkbox", { name: /Seminar second/ })).toBeEnabled();
});

it("shows saved colors immediately but requires a fresh check before selection", async () => {
 const transport = createMemoryTransport({ calendarReviews: { color: { first: review("first") } } });
 const check = transport.hold("calendarReview.loadColor");
 render(<ProductTransportProvider transport={transport}><TodayCalendarColorGroup messages={[savedPreview()]}/></ProductTransportProvider>);
 expect(screen.getByRole("checkbox", {name:/Seminar first/})).toBeDisabled();
 expect(screen.getByText(/Checking current calendar colors/)).toBeVisible();
 await waitFor(() => expect(check.waiting).toBe(1));
 check.release();
 await waitFor(() => expect(screen.getByRole("checkbox", {name:/Seminar first/})).toBeEnabled());
 expect(screen.queryByText(/Checking current calendar colors/)).not.toBeInTheDocument();
});

it("does not allow a saved preview to be selected if fresh verification fails", async () => {
 const transport = createMemoryTransport({ calendarReviews: { color: { first: review("first") } } });
 transport.fail("calendarReview.loadColor", new CalendarReviewError("unavailable"));
 render(<ProductTransportProvider transport={transport}><TodayCalendarColorGroup messages={[savedPreview()]}/></ProductTransportProvider>);
 expect(await screen.findByRole("alert")).toHaveTextContent("An event could not be checked.");
 expect(screen.queryByRole("checkbox", {name:/Seminar first/})).not.toBeInTheDocument();
 expect(screen.getByRole("button", {name:"Apply to selected events"})).toBeDisabled();
 expect(screen.getByRole("button", {name:"Reload review"})).toBeEnabled();
});

it("shows batch progress immediately, preserves outcomes through feed refresh, and waits for Done", async () => {
 const { transport, rerender } = mount(<TodayCalendarColorGroup messages={messages} onDone={onDone}/>);
 const writes = transport.hold("calendarReview.decideColor");
 await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
 for (const checkbox of screen.getAllByRole("checkbox")) await userEvent.click(checkbox);
 await userEvent.click(screen.getByRole("button", {name: "Apply to selected events"}));
 expect(screen.getByText("Applying colors…")).toBeVisible();
 expect(screen.getByText(/0 of 2 events finished/)).toBeVisible();
 expect(screen.getByRole("button", {name: "Applying…"})).toBeDisabled();
 rerender(<TodayCalendarColorGroup messages={[messages[1]]} onDone={onDone}/>);
 const confirmed: string[] = [];
 const unsubscribe = onChange("calendarReviewResolved", event => confirmed.push((event as CustomEvent<string>).detail));
 try {
   await waitFor(() => expect(writes.waiting).toBe(1));
   expect(confirmed).toEqual([]);
   await act(async () => writes.release());
   expect(confirmed).toEqual(["first"]);
   expect(screen.getByText(/1 of 2 events finished/)).toBeVisible();
 } finally {
   unsubscribe();
 }
 expect(screen.getByText("Color applied.")).toBeVisible();
 await waitFor(() => expect(writes.waiting).toBe(1));
 await act(async () => writes.release());
 rerender(<TodayCalendarColorGroup messages={[]} onDone={onDone}/>);
 expect(screen.getByText("All selected events saved")).toBeVisible();
 expect(screen.getByText("Colors applied to 2 events.")).toBeVisible();
 expect(screen.getAllByText("Color applied.")).toHaveLength(2);
 expect(onDone).not.toHaveBeenCalled();
 await userEvent.click(screen.getByRole("button", {name: "Done"}));
 expect(onDone).toHaveBeenCalledTimes(1);
});

it("reports partial uncertainty without claiming success or retrying", async () => {
 const { transport } = mount(<TodayCalendarColorGroup messages={messages}/>);
 transport.respond("calendarReview.decideColor", (id: string) => id === "first" ? "color_applied" : Promise.reject(new CalendarReviewError("unavailable")));
 await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(2));
 for (const checkbox of screen.getAllByRole("checkbox")) await userEvent.click(checkbox);
 await userEvent.click(screen.getByRole("button", {name: "Apply to selected events"}));
 expect(await screen.findByText("Some results need checking")).toBeVisible();
 expect(screen.getByText(/1 saved; 1 unconfirmed/)).toBeVisible();
 expect(screen.queryByText("All selected events saved")).not.toBeInTheDocument();
 expect(decisions(transport)).toHaveLength(2);
});

it("uses distinct saving and completion copy when keeping colors", async () => {
 const { transport } = mount(<TodayCalendarColorGroup messages={[messages[0]]}/>);
 const write = transport.hold("calendarReview.decideColor");
 await userEvent.click(await screen.findByRole("checkbox"));
 await userEvent.click(screen.getByRole("button", {name: "Keep selected colors"}));
 expect(screen.getByText("Keeping current colors…")).toBeVisible();
 await waitFor(() => expect(write.waiting).toBe(1));
 await act(async () => write.release());
 expect(screen.getByText("Existing colors kept for 1 event.")).toBeVisible();
});
