import { beforeEach, describe, expect, it, vi } from "vitest";
import { listCalendarGaps } from "./calendar-gaps";
import { calendarCommitmentFingerprint } from "./calendar-gap-evidence";

const mocks = vi.hoisted(() => ({ google: vi.fn() }));
vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.google }));
vi.mock("./connected-update-source", () => ({
  updateData: async (query: PromiseLike<{ data: unknown }>) => (await query).data,
}));

const now = Date.parse("2026-11-07T00:00:00Z");
const startsAt = "2026-11-07T08:30:00.000Z";
const fever = {
  id: "fever", subject: "Your tickets for Candlelight : The World of Joe Hisaishi",
  received_at: "2026-11-03T13:26:32Z", text_body: "View in browser",
  html_body: "<div>Sat 07 Nov - 05:30 PM</div><div>観世能楽堂</div>",
};
const usra = {
  id: "usra", subject: "Two Weeks to Book Your USRA 2027 Ride",
  received_at: "2026-11-06T00:00:00Z", text_body: "Optional ride, Sat 07 Nov - 05:30 PM. Book now if interested.",
};
function setup({ local = [], connector = null, assessed = [], invites = [] }: {
  local?: unknown[]; connector?: object | null; assessed?: unknown[]; invites?: unknown[];
} = {}) {
  const owner = vi.fn();
  const db = {
    from(table: string) {
      let data: unknown = table === "workspace_calendar_items" ? local
        : table === "calendar_connectors" ? connector
        : table === "manager_proactive_settings" ? { time_zone: "Asia/Tokyo", paused: false }
        : table === "email_calendar_invites" ? invites
        : [];
      const query = {
        select: () => query, eq: (key: string, value: unknown) => { if (key === "user_id") owner(value); return query; },
        gte: () => query, order: () => query, limit: () => query, in: () => query,
        not: () => { data = assessed; return query; },
        or: () => { data = [fever, usra]; return query; },
        maybeSingle: async () => ({ data }),
        then: (resolve: (result: unknown) => void) => resolve({ data }),
      };
      return query;
    },
  };
  return { owner, db: db as unknown as NonNullable<Parameters<typeof listCalendarGaps>[2]> };
}

beforeEach(() => { mocks.google.mockReset().mockResolvedValue([]); });

describe("confirmed calendar gaps", () => {
  it("surfaces the older Fever ticket on Today and Updates, but never the optional USRA offer", async () => {
    const { owner, db } = setup();
    for (const urgentOnly of [true, false]) {
      const result = await listCalendarGaps("owner", urgentOnly, db, now);
      expect(result).toMatchObject({
        gaps: [{ id: "fever", event: { startsAt, location: "観世能楽堂" } }], unavailable: false,
      });
    }
    expect(owner.mock.calls.every(([userId]) => userId === "owner")).toBe(true);
  });

  describe("all-day placeholders", () => {
    const content = { text_body: "Joint seminar dinner on Friday, December 18.", html_body: null, attachment_summaries: [] };
    const quote = { sourceId: "current", quote: "dinner on Friday, December 18" };
    const placeholderMail = {
      id: "dinner", subject: "Joint Seminar Gathering", received_at: "2026-11-18T12:52:00Z", ...content,
      triage_decision_evidence: {
        calendarCommitmentFingerprint: calendarCommitmentFingerprint(content),
        assessment: { relationship: "directed", consequence: "routine", next: "none", urgency: "low", resolution: "open", confidence: .8, evidence: [],
          calendarCommitment: { title: "Joint seminar dinner", startsAt: "2026-12-18", allDay: true, location: "", confirmation: quote, timing: quote } },
      },
    };
    const clock = Date.parse("2026-11-22T00:00:00Z");

    // The ticket query in this fixture always returns the Fever receipt, so look only at the dinner.
    const dinnerGaps = async (local: unknown[] = []) =>
      (await listCalendarGaps("owner", false, setup({ assessed: [placeholderMail], local }).db, clock)).gaps.filter(gap => gap.id === "dinner");

    it("leaves a parsed invite to its card (step 7c)", async () => {
      const gaps = async (invites: unknown[]) =>
        (await listCalendarGaps("owner", false, setup({ assessed: [placeholderMail], invites }).db, clock)).gaps.filter(gap => gap.id === "dinner");
      expect(await gaps([{ user_id: "owner", message_id: "dinner", method: "REQUEST" }])).toEqual([]);
      // Another user's invite row for the same id never hides this user's suggestion.
      expect(await gaps([{ user_id: "someone-else", message_id: "dinner", method: "REQUEST" }])).toHaveLength(1);
    });

    it("surfaces a placeholder with no saved entry", async () => {
      expect(await dinnerGaps()).toMatchObject([{ id: "dinner", event: { allDay: true, startsAt: "2026-12-18T12:00:00.000Z" } }]);
    });
    it("treats a saved all-day entry of the same title and date as already on the calendar", async () => {
      expect(await dinnerGaps([{ title: "Joint Seminar Dinner", starts_at: "2026-12-18T12:00:00.000Z", all_day: true }])).toEqual([]);
    });
    it("does not count another title, another date, or a timed entry as the placeholder", async () => {
      for (const other of [
        { title: "Faculty lunch", starts_at: "2026-12-18T12:00:00.000Z", all_day: true },
        { title: "Joint seminar dinner", starts_at: "2026-12-19T12:00:00.000Z", all_day: true },
        { title: "Joint seminar dinner", starts_at: "2026-12-18T10:00:00.000Z", all_day: false },
      ]) {
        expect(await dinnerGaps([other])).toHaveLength(1);
      }
    });
  });

  it("retains an elapsed Fever ticket for review in Updates and on its local Today", async () => {
    const elapsed = Date.parse("2026-11-07T14:00:00Z");
    for (const urgentOnly of [true, false]) {
      expect((await listCalendarGaps("owner", urgentOnly, setup().db, elapsed)).gaps)
        .toMatchObject([{ id: "fever", event: { startsAt } }]);
    }
    const tomorrow = Date.parse("2026-11-07T15:00:00Z");
    expect((await listCalendarGaps("owner", false, setup().db, tomorrow)).gaps)
      .toMatchObject([{ id: "fever" }]);
    expect((await listCalendarGaps("owner", true, setup().db, tomorrow)).gaps).toEqual([]);
  });
  it("suppresses a matching local or connected calendar occurrence", async () => {
    const title = "Candlelight: The World of Joe Hisaishi";
    expect((await listCalendarGaps("owner", true, setup({ local: [{ title, starts_at: startsAt }] }).db, now)).gaps).toEqual([]);
    mocks.google.mockResolvedValueOnce([{ title, startsAt }]);
    expect((await listCalendarGaps("owner", true, setup().db, now)).gaps).toEqual([]);
  });

  it("withholds missing-event claims during a connected calendar outage", async () => {
    mocks.google.mockRejectedValueOnce(new Error("Google timed out"));
    expect(await listCalendarGaps("owner", true, setup({ connector: { status: "configured" } }).db, now))
      .toEqual({ gaps: [], unavailable: true });
  });

  it("uses a grounded non-ticket assessment and omits it when the original evidence changes", async () => {
    const mail = { id: "clinic", subject: "Your appointment is confirmed", received_at: fever.received_at,
      text_body: "Your clinic appointment is confirmed for November 12 at 11:00 JST." };
    const assessment = {
      relationship: "commitment", consequence: "material", next: "none", urgency: "medium", resolution: "resolved",
      confidence: 0.98, evidence: [], calendarCommitment: { title: "Clinic appointment", location: "",
        startsAt: "2026-11-12T11:00:00+09:00", confirmation: { sourceId: "current", quote: mail.subject },
        timing: { sourceId: "current", quote: mail.text_body } },
    };
    const assessed = { ...mail, triage_decision_evidence: {
      assessment, calendarCommitmentFingerprint: calendarCommitmentFingerprint(mail),
    } };
    expect((await listCalendarGaps("owner", false, setup({ assessed: [assessed] }).db, now)).gaps.map(item => item.id))
      .toEqual(["fever", "clinic"]);
    expect((await listCalendarGaps("owner", true, setup({ assessed: [assessed] }).db, now)).gaps.map(item => item.id))
      .toEqual(["fever"]);
    expect((await listCalendarGaps("owner", false, setup({
      assessed: [{ ...assessed, text_body: "The appointment was cancelled." }],
    }).db, now)).gaps.map(item => item.id)).toEqual(["fever"]);
  });
});
