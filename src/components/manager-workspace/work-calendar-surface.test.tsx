import { calendarSchemePreset } from "@/lib/calendar-scheme";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarEventEditor, type CalendarEventFormValue, WorkCalendarSurface, formatEventDate } from "./work-calendar-surface";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

function renderCalendar(ui: Parameters<typeof renderWithIntl>[0]) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 7, 11, 12));
  const result = renderWithIntl(ui, { locale: "en" });
  vi.useRealTimers();
  return result;
}

describe("WorkCalendarSurface", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("opens the event editor when the user selects an Albarque event", () => {
    renderCalendar(
      <WorkCalendarSurface
        items={[{
          id: "event-1",
          title: "Planning session",
          kind: "other",
          startsAt: "2026-08-11T09:00:00.000Z",
          updatedAt: "2026-08-11T08:00:00.000Z",
          colorId: "2"
        }]}
        editor={<div>Event editor</div>}
        onEdit={() => undefined}
      />
    );

    const event = screen.getByRole("button", { name: "Planning session" });
    expect(event).toHaveStyle({ "--om-calendar-event-color": "#33b679" });
    fireEvent.click(event);

    expect(screen.getByText("Event editor")).toBeInTheDocument();
  });
  it("shows relationship follow-ups and opens the person instead of the event editor", () => {
    window.history.replaceState(null, "", "/calendar");
    renderCalendar(<WorkCalendarSurface
      items={[]}
      relationshipFollowUps={[{ id: "person-1", title: "Follow up: Clara", date: "2026-08-14" }]}
      editor={<div>Event editor</div>}
      onEdit={vi.fn()}
    />);
    fireEvent.click(screen.getByRole("button", { name: "Follow up: Clara" }));
    expect(window.location.pathname).toBe("/relationships/person-1");
    expect(screen.queryByText("Event editor")).not.toBeInTheDocument();
  });

  it("opens a directly linked local event and clears the link parameter", async () => {
    window.history.replaceState(null, "", "/calendar?itemId=event-1");
    const onEdit = vi.fn();
    renderCalendar(
      <WorkCalendarSurface
        items={[{ id: "event-1", title: "Linked planning", kind: "other", startsAt: "2026-08-11T09:00:00.000Z", updatedAt: "2026-08-11T08:00:00.000Z" }]}
        editor={<div>Linked event editor</div>}
        onEdit={onEdit}
      />
    );

    expect(await screen.findByText("Linked event editor")).toBeInTheDocument();
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "event-1" }));
    expect(new URLSearchParams(window.location.search).has("itemId")).toBe(false);
  });

  it("shows the Google event colour and opens its Google editor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true,
      reauthRequired: false,
      events: [{
        id: "google-1",
        title: "Google planning",
        startsAt: "2026-08-11T09:00:00.000Z",
        allDay: false,
        displayColor: "#d50000",
        htmlLink: "https://calendar.google.com/calendar/event?eid=google-1",
        albarqueEvent: false
      }]
    }))));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    const event = await screen.findByRole("button", { name: "Google planning" });
    expect(event).toHaveStyle({ "--om-calendar-event-color": "#d50000" });
    fireEvent.click(event);
    expect(screen.getByRole("link", { name: "Edit in Google Calendar" })).toHaveAttribute("href", "https://calendar.google.com/calendar/event?eid=google-1");
    expect(screen.queryByRole("button", { name: "Edit event" })).not.toBeInTheDocument();
  });

  it("edits a Google event in place and refreshes the month after saving", async () => {
    let title = "Wedding";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("eventId=google-1")) {
        if (init?.method === "PATCH") {
          expect(JSON.parse(String(init.body))).toEqual({ etag: '"version-1"', title: "Wedding reception" });
          title = "Wedding reception";
          return Response.json({ saved: true });
        }
        return Response.json({ etag: '"version-1"', title, startsAt: "2026-08-11", endsAt: "2026-08-12", allDay: true, location: "", notes: "Bring the invitation", recurring: true });
      }
      return Response.json({ connected: true, events: [{ id: "google-1", title, startsAt: "2026-08-11", endsAt: "2026-08-12", allDay: true, canEdit: true }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Local editor</div>} onEdit={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Wedding" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit event" }));
    expect(await screen.findByDisplayValue("Bring the invitation")).toBeInTheDocument();
    expect(screen.getByLabelText("End date")).toHaveValue("2026-08-11");
    expect(screen.getByText("Changes apply to this occurrence only.")).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Wedding"), { target: { value: "Wedding reception" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("button", { name: "Wedding reception" })).toBeInTheDocument();
  });

  it("opens a directly linked Google event after the connected read completes", async () => {
    window.history.replaceState(null, "", "/calendar?googleEvent=google-1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true,
      events: [{ id: "google-1", title: "Linked Google planning", startsAt: "2026-08-11T09:00:00.000Z", allDay: false, htmlLink: "https://calendar.google.com/calendar/event?eid=google-1", albarqueEvent: false }]
    }))));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    expect(await screen.findByRole("link", { name: "Edit in Google Calendar" })).toHaveAttribute("href", "https://calendar.google.com/calendar/event?eid=google-1");
    expect(new URLSearchParams(window.location.search).has("googleEvent")).toBe(false);
  });

  it("starts a clean local event after selecting an external Google event", async () => {
    const onCreate = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true,
      reauthRequired: false,
      events: [{
        id: "google-1",
        title: "External planning",
        startsAt: "2026-08-11T09:00:00.000Z",
        allDay: false,
        htmlLink: "https://calendar.google.com/calendar/event?eid=google-1",
        albarqueEvent: false
      }]
    }))));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>New local editor</div>} onCreate={onCreate} onEdit={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "External planning" }));
    expect(screen.getByRole("link", { name: "Edit in Google Calendar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add event" }));

    expect(onCreate).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "Mina" })).not.toBeInTheDocument();
    expect(screen.getByText("New local editor")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit in Google Calendar" })).not.toBeInTheDocument();
  });

  it("does not render an Albarque event a second time from the Google overlay", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true,
      reauthRequired: false,
      events: [{
        id: "google-copy",
        title: "Planning session",
        startsAt: "2026-08-11T09:00:00.000Z",
        allDay: false,
        albarqueEvent: true
      }]
    }))));

    renderCalendar(<WorkCalendarSurface items={[{
      id: "event-1",
      title: "Planning session",
      kind: "other",
      startsAt: "2026-08-11T09:00:00.000Z",
      updatedAt: "2026-08-11T08:00:00.000Z"
    }]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    await waitFor(() => expect(screen.getAllByRole("button", { name: "Planning session" })).toHaveLength(1));
  });

  it("keeps the newest month when an earlier Google Calendar response resolves late", async () => {
    const requests: Array<{ resolve: (response: Response) => void }> = [];
    vi.stubGlobal("fetch", vi.fn((url) => String(url) === "/api/calendar/color-scheme/v2" ? Promise.resolve(new Response(JSON.stringify({ scheme: calendarSchemePreset("simple"), version: null, legacyVersion: null, source: "default" })))
      : String(url).startsWith("/api/extensions/calendar-layers") ? Promise.resolve(new Response(JSON.stringify({ layers: [] }))) : new Promise<Response>((resolve) => {
      requests.push({ resolve });
    })));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    await waitFor(() => expect(requests).toHaveLength(2));

    await act(async () => {
      requests[1].resolve(new Response(JSON.stringify({
        connected: true,
        reauthRequired: false,
        events: [{ id: "new-month", title: "New month event", startsAt: "2026-09-10T09:00:00.000Z", allDay: false, albarqueEvent: false }]
      })));
    });
    expect(await screen.findByRole("button", { name: "New month event" })).toBeInTheDocument();

    await act(async () => {
      requests[0].resolve(new Response(JSON.stringify({
        connected: true,
        reauthRequired: false,
        events: [{ id: "old-month", title: "Old month event", startsAt: "2026-08-10T09:00:00.000Z", allDay: false, albarqueEvent: false }]
      })));
    });
    expect(screen.queryByRole("button", { name: "Old month event" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New month event" })).toBeInTheDocument();
  });

  it("uses a calendar-style event form with all-day, colour, reminder, location, and notes", () => {
    function EditorHarness() {
      const [value, setValue] = useState<CalendarEventFormValue>({
        title: "",
        startsAt: "2026-08-11T09:00:00.000Z",
        endsAt: "2026-08-11T10:00:00.000Z",
        allDay: false,
        location: "",
        notes: "",
        colorId: "9",
        reminderMinutes: ""
      });
      return <CalendarEventEditor value={value} onChange={(field, next) => setValue((current) => ({ ...current, [field]: next }))} onSubmit={() => undefined} />;
    }

    renderWithIntl(<EditorHarness />, { locale: "en" });

    expect(screen.getByLabelText("Start date")).toHaveAttribute("type", "date");
    expect(screen.getByLabelText("Start time")).toHaveAttribute("type", "time");
    expect(screen.queryByLabelText("Kind")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Link type")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(screen.queryByLabelText("Start time")).not.toBeInTheDocument();
    expect(screen.getByLabelText("End date")).toHaveAttribute("type", "date");
    const options = screen.getByText("Color, reminder and notes").closest("details")!;
    expect(options).not.toHaveAttribute("open");
    options.open = true;
    expect(screen.getByLabelText("Reminder")).toBeInTheDocument();
    expect(screen.getByLabelText("Location")).toBeInTheDocument();
    expect(screen.getByLabelText("Notes")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Tomato" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(25);
    expect(screen.getByRole("radio", { name: "Tomato" })).toHaveStyle({ backgroundColor: "#d50000" });
    expect(screen.getByRole("radio", { name: "Tomato" })).toHaveAttribute("aria-describedby", "calendar-colour-tooltip-11");
    expect(screen.getByRole("tooltip", { name: "Tomato", hidden: true })).toHaveTextContent("Tomato");
    fireEvent.click(screen.getByRole("radio", { name: "Automatic (use color scheme)" }));
    expect(screen.getByRole("radio", { name: "Automatic (use color scheme)" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Tomato" }));
    expect(screen.getByRole("radio", { name: "Tomato" })).toHaveAttribute("aria-checked", "true");
  });

  it("renders a local all-day event as continuous week segments through its inclusive end date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 11, 12));
    const onEdit = vi.fn();
    renderCalendar(<WorkCalendarSurface items={[{
      id: "hokkaido", title: "Hokkaido", kind: "other", startsAt: "2026-08-13T12:00:00.000Z", endsAt: "2026-08-18T12:00:00.000Z", allDay: true, updatedAt: "2026-08-11T00:00:00.000Z", colorId: "7"
    }]} editor={<div>Event editor</div>} onEdit={onEdit} />);

    const segments = screen.getAllByRole("button", { name: "Hokkaido" });
    expect(segments).toHaveLength(2);
    expect(segments[0]).toHaveStyle({ gridColumn: "5 / 8" });
    expect(segments[1]).toHaveStyle({ gridColumn: "1 / 4" });
    fireEvent.click(segments[1]!);
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "hokkaido" }));
    vi.useRealTimers();
  });

  it("shows the Diary layer only once it is turned on, and previews a day", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 7, 11, 12));
    window.localStorage.removeItem("albarque.calendar.layers");
    const layer = {
      extensionId: "org.albarque.diary", slug: "diary", label: { en: "Diary" }, icons: { great: "😄" },
      days: [{ date: "2026-08-11", mark: "great", media: null, excerpt: "Dinner with Ken", count: 1 }],
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(String(url).startsWith("/api/extensions/calendar-layers") ? { layers: [layer] } : { connected: false, events: [] }))));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    const toggle = await screen.findByRole("checkbox", { name: "Diary" });
    expect(screen.queryByRole("button", { name: "Diary entry" })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole("button", { name: "Diary entry" }));
    expect(screen.getByText("Dinner with Ken")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in Diary" })).toHaveAttribute("href", expect.stringContaining("/extensions/diary?view=month&date=2026-08-11"));
    expect(JSON.parse(window.localStorage.getItem("albarque.calendar.layers") ?? "[]")).toEqual(["org.albarque.diary"]);
    vi.useRealTimers();
  });

  it("uses Google all-day end dates as exclusive when rendering range segments", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 11, 12));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      connected: true, reauthRequired: false,
      events: [{ id: "google-hokkaido", title: "Google Hokkaido", startsAt: "2026-08-13", endsAt: "2026-08-18", allDay: true, displayColor: "#039be5", albarqueEvent: false }]
    }))));

    renderCalendar(<WorkCalendarSurface items={[]} editor={<div>Event editor</div>} onEdit={() => undefined} />);

    await act(async () => { await Promise.resolve(); });
    const segments = screen.getAllByRole("button", { name: "Google Hokkaido" });
    expect(segments).toHaveLength(2);
    expect(segments[0]).toHaveStyle({ gridColumn: "5 / 8" });
    expect(segments[1]).toHaveStyle({ gridColumn: "1 / 3" });
    vi.useRealTimers();
  });

  it("opens the new event form from Add event and submits it", () => {
    const onSubmit = vi.fn();
    renderCalendar(
      <WorkCalendarSurface
        items={[]}
        onEdit={() => undefined}
        editor={<CalendarEventEditor value={{ title: "", startsAt: "2026-08-11T09:00:00.000Z", endsAt: "2026-08-11T10:00:00.000Z", allDay: false, location: "", notes: "", colorId: "9", reminderMinutes: "" }} onChange={() => undefined} onSubmit={onSubmit} />}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Add event" }));
    expect(screen.queryByRole("tab", { name: "Manual" })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Add event" })[1]);

    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("shows a selected day agenda on compact mobile viewports and opens tapped events", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 11, 12));
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 680px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    const onEdit = vi.fn();
    const item = {
      id: "evt-mobile-1",
      title: "Dentist checkup",
      kind: "reminder" as const,
      startsAt: "2026-08-12T09:30:00",
      allDay: false,
      location: "Shinjuku Clinic",
      status: "scheduled" as const,
      createdAt: "2026-08-01T00:00:00Z",
      updatedAt: "2026-08-01T00:00:00Z",
    };

    try {
      const holiday = { ...item, id: "evt-mobile-2", title: "Founders day", kind: "other" as const, startsAt: "2026-08-12", allDay: true, location: undefined };
      renderCalendar(<WorkCalendarSurface items={[item, holiday]} editor={<div>Event editor</div>} onEdit={onEdit} />);
      // Phones show the month as a date picker: no event titles in the grid, one dot per event.
      expect(document.querySelector(".om-month-week-events")).toBeNull();
      expect(document.querySelector(".om-month-event")).toBeNull();
      const dayButton = screen.getByRole("button", { name: /August 12.*2 events/i });
      expect(dayButton.querySelectorAll(".om-month-day-dot")).toHaveLength(2);
      expect(dayButton).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(dayButton);
      expect(dayButton).toHaveAttribute("aria-pressed", "true");

      const agenda = screen.getByRole("region", { name: /Aug 12/i });
      expect(agenda).toBeInTheDocument();
      const agendaItems = Array.from(agenda.querySelectorAll(".om-calendar-mobile-agenda-item"));
      expect(agendaItems).toHaveLength(2);
      expect(agendaItems.find(element => element.textContent?.includes("Founders day"))?.textContent).toContain("All day");
      const agendaEvent = agendaItems.find(element => element.textContent?.includes("Dentist checkup"));
      expect(agendaEvent?.textContent).toContain("Dentist checkup");
      expect(agendaEvent?.textContent).toContain("Shinjuku Clinic");
      fireEvent.click(agendaEvent!);
      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "evt-mobile-1" }));

      // Changing month moves the selected day into that month (the 1st when not the current month).
      fireEvent.click(screen.getByRole("button", { name: "Next month" }));
      expect(screen.getByRole("region", { name: /Sep 1\b/i })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
      expect(screen.getByRole("region", { name: /Aug 1\b/i })).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
      vi.useRealTimers();
    }
  });

});

describe("formatEventDate", () => {
  it("keeps the start and end time of a timed Google event", () => {
    const startsAt = new Date(2026, 11, 11, 15, 0).toISOString();
    const endsAt = new Date(2026, 11, 11, 16, 30).toISOString();
    const label = formatEventDate({ startsAt, endsAt, allDay: false }, "en");
    expect(label).toContain("Dec 11, 2026");
    expect(label).toMatch(/3:00/);
    expect(label).toMatch(/4:30\sPM/);
    expect(label).not.toContain("12:00");
  });

  it("shows a timed event with no end as its start time", () => {
    const label = formatEventDate({ startsAt: new Date(2026, 11, 10, 10, 45).toISOString(), allDay: false }, "en");
    expect(label).toMatch(/Dec 10, 2026, 10:45\sAM/);
  });

  it("shows a one-day all-day event as one date, using Google's exclusive end", () => {
    expect(formatEventDate({ startsAt: "2026-12-18", endsAt: "2026-12-19", allDay: true }, "en")).toBe("Friday, December 18, 2026");
  });

  it("shows a multi-day all-day event as a date range", () => {
    const label = formatEventDate({ startsAt: "2026-12-18", endsAt: "2026-12-21", allDay: true }, "en");
    expect(label).toContain("18");
    expect(label).toContain("20");
    expect(label).not.toContain("21");
  });
});
