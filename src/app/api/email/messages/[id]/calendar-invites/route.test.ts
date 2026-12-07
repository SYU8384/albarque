import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The invite card's API. The fake database applies the route's own filters to rows belonging to
 * two users, so a missing user scope shows up as a leaked row rather than as a missed mock call.
 */

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const calls: { table: string; filters: [string, unknown][] }[] = [];

function query(table: string) {
  const filters: [string, unknown][] = [];
  const ranges: Array<(row: Row) => boolean> = [];
  calls.push({ table, filters });
  let rows = () => (tables[table] ?? []).filter(row => ranges.every(test => test(row)) && filters.every(([key, value]) =>
    Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
  const chain = {
    select: () => chain,
    lt: (key: string, value: string) => { ranges.push(row => Date.parse(String(row[key])) < Date.parse(value)); return chain; },
    gt: (key: string, value: string) => { ranges.push(row => Date.parse(String(row[key])) > Date.parse(value)); return chain; },
    eq: (key: string, value: unknown) => { filters.push([key, value]); return chain; },
    in: (key: string, values: unknown[]) => { filters.push([key, values]); return chain; },
    order: (key: string) => {
      const before = rows;
      rows = () => [...before()].sort((a, b) => String(a[key]).localeCompare(String(b[key])));
      return chain;
    },
    limit: (n: number) => Promise.resolve({ data: rows().slice(0, n), error: null }),
    maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
  };
  return chain;
}

const mocks = vi.hoisted(() => ({ auth: vi.fn(), google: vi.fn(), account: vi.fn() }));
vi.mock("@/lib/server/updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.google }));
vi.mock("@/lib/server/mail-accounts", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/mail-accounts")>(),
  loadMailAccount: mocks.account,
  mailAccountReadOnly: (account: { encrypted_credentials?: string }) => account.encrypted_credentials === "read-only",
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.auth,
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: (table: string) => query(table) }),
}));
import { GET } from "./route";

const alice = "5a178c96-b455-4bb2-8f8b-71633dd928af";
const bob = "0c1f6f43-8b52-4d7f-9a43-58fcbd2a1e60";
const aliceMessage = "33ed2228-d510-4340-8327-b04520c5a4c8";
const bobMessage = "8d1e9a52-6f2b-4b51-9f0e-2a4f7f0c3b11";
const aliceAccount = "a1a1a1a1-0000-4000-8000-000000000001";

function invite(overrides: Row): Row {
  return {
    id: crypto.randomUUID(), user_id: alice, message_id: aliceMessage, ical_uid: "weekly@example.org",
    recurrence_id: null, sequence: 0, method: "REQUEST", status: "CONFIRMED", summary: "Team sync",
    starts_at: "2026-12-08T01:00:00+00:00", ends_at: "2026-12-08T01:30:00+00:00", all_day: false,
    tzid: "America/New_York", rrule: null, location: "Room 4", conference_url: "https://meet.google.com/abc-defg-hij",
    organizer_email: "lead@example.org", organizer_name: "Lead", attendee_email: "alice@example.org",
    attendee_name: null, partstat: "NEEDS-ACTION",
    ...overrides,
  };
}

function get(id: string) {
  return GET(new NextRequest(`http://localhost/api/email/messages/${id}/calendar-invites`), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  calls.length = 0;
  mocks.auth.mockResolvedValue({ id: alice });
  mocks.google.mockReset().mockResolvedValue(undefined);
  mocks.account.mockReset().mockImplementation(async (user: string, id: string) => {
    if (id !== aliceAccount || user !== alice) throw new Error("Account not found.");
    return { id, user_id: alice, email: "alice@example.org", provider: "outlook", transport: "graph", status: "connected", enabled: true, encrypted_credentials: "fixture" };
  });
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
  tables.workspace_calendar_items = [];
  tables.email_messages = [{ id: aliceMessage, user_id: alice }, { id: bobMessage, user_id: bob }];
  tables.email_calendar_invites = [
    invite({ id: "a-series", rrule: "FREQ=WEEKLY;BYDAY=TU", partstat: "ACCEPTED" }),
    invite({ id: "a-reply", method: "REPLY" }),
    invite({ id: "b-invite", user_id: bob, message_id: bobMessage, summary: "Bob's board meeting" }),
    // A row that wrongly names Alice's message under Bob's account must still never reach Alice.
    invite({ id: "b-stray", user_id: bob, summary: "Bob's stray row" }),
  ];
});

describe("GET /api/email/messages/[id]/calendar-invites", () => {
  it("returns the signed-in user's invites for their own message", async () => {
    const response = await get(aliceMessage);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { invites } = await response.json();
    expect(invites.map((row: Row) => row.id)).toEqual(["a-series"]);
    expect(invites[0]).toMatchObject({
      title: "Team sync", cancelled: false, allDay: false, rrule: "FREQ=WEEKLY;BYDAY=TU",
      organizerTimeZone: "America/New_York", response: "accepted",
      organizer: { email: "lead@example.org", name: "Lead" },
      conferenceUrl: "https://meet.google.com/abc-defg-hij",
    });
    for (const call of calls) expect(call.filters).toContainEqual(["user_id", alice]);
  });

  it("answers 404 for another user's message without reading its invites", async () => {
    const response = await get(bobMessage);
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain("board meeting");
    expect(calls.map(call => call.table)).toEqual(["email_messages"]);
  });

  it("answers 404 for an unknown or malformed message ID", async () => {
    expect((await get(crypto.randomUUID())).status).toBe(404);
    expect((await get("not-a-uuid")).status).toBe(404);
  });

  it("returns an empty list for an owned message without invites", async () => {
    tables.email_calendar_invites = [];
    await expect((await get(aliceMessage)).json()).resolves.toEqual({ invites: [] });
  });

  it("marks a CANCEL message, and a CANCELLED status, as cancelled", async () => {
    tables.email_calendar_invites = [
      invite({ id: "cancel", method: "CANCEL", starts_at: "2026-12-09T01:00:00+00:00" }),
      invite({ id: "status", ical_uid: "other@example.org", status: "CANCELLED" }),
    ];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites.map((row: Row) => [row.id, row.cancelled])).toEqual([["status", true], ["cancel", true]]);
  });

  it("keeps all-day dates as dates and drops the organizer zone", async () => {
    tables.email_calendar_invites = [invite({
      all_day: true, tzid: null, starts_at: "2026-12-24T00:00:00+00:00", ends_at: "2026-12-26T00:00:00+00:00",
    })];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0]).toMatchObject({
      allDay: true, startsAt: "2026-12-24T00:00:00.000Z", endsAt: "2026-12-26T00:00:00.000Z", organizerTimeZone: null,
    });
  });

  it("drops a non-https meeting link and an unknown zone, and reports a mailbox that is not a guest", async () => {
    tables.email_calendar_invites = [invite({
      conference_url: "javascript:alert(1)", tzid: "Not/AZone", attendee_email: null, partstat: null,
    })];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0]).toMatchObject({ conferenceUrl: null, organizerTimeZone: null, attendee: null, response: null });
  });

  it("requires a signed-in user", async () => {
    mocks.auth.mockRejectedValue(new Error("Unauthorized"));
    expect((await get(aliceMessage)).status).not.toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe("invite card state for responding (step 7d)", () => {
  const future = { starts_at: "2027-01-12T15:00:00+00:00", ends_at: "2027-01-12T16:00:00+00:00" };

  it("offers Accept, Maybe and Decline for a connected account's invite", async () => {
    tables.email_calendar_invites = [invite({ id: "a", account_id: aliceAccount, ...future })];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0]).toMatchObject({ responseUnavailable: null, calendar: { state: "absent" }, clashes: [] });
  });

  it("offers no response from a read-only Outlook account", async () => {
    mocks.account.mockResolvedValue({ id: aliceAccount, user_id: alice, email: "alice@example.org", provider: "outlook", transport: "graph", status: "connected", enabled: true, encrypted_credentials: "read-only" });
    tables.email_calendar_invites = [invite({ id: "a", account_id: aliceAccount, ...future })];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0].responseUnavailable).toBe("read_only");
  });

  it("offers no response for legacy mail without a mailbox account", async () => {
    tables.email_calendar_invites = [invite({ id: "a", account_id: null, ...future })];
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0].responseUnavailable).toBe("no_account");
    expect(mocks.account).not.toHaveBeenCalled();
  });

  it("says the event is already on the calendar, from the user's own item or a Google copy", async () => {
    tables.email_calendar_invites = [invite({ id: "a", account_id: aliceAccount, ...future })];
    tables.workspace_calendar_items = [
      { id: "bob-item", user_id: bob, ical_uid: "weekly@example.org", title: "Bob", starts_at: future.starts_at, ends_at: future.ends_at, all_day: false },
    ];
    let { invites } = await (await get(aliceMessage)).json();
    // Bob's item with the same UID is not Alice's calendar, and does not clash for her.
    expect(invites[0]).toMatchObject({ calendar: { state: "absent" }, clashes: [] });

    tables.workspace_calendar_items.push({ id: "alice-item", user_id: alice, ical_uid: "weekly@example.org", title: "Team sync", starts_at: future.starts_at, ends_at: future.ends_at, all_day: false });
    ({ invites } = await (await get(aliceMessage)).json());
    expect(invites[0].calendar).toEqual({ state: "present", source: "albarque", calendarItemId: "alice-item" });

    tables.workspace_calendar_items = [];
    mocks.google.mockResolvedValue([{ id: "google:1", icalUid: "weekly@example.org", title: "Team sync", startsAt: "2027-01-12T15:00:00Z", endsAt: "2027-01-12T16:00:00Z", allDay: false }]);
    ({ invites } = await (await get(aliceMessage)).json());
    expect(invites[0]).toMatchObject({ calendar: { state: "present", source: "google" }, clashes: [] });
  });

  it("lists overlapping timed events, and leaves declined, free or other-tenant events out", async () => {
    tables.email_calendar_invites = [invite({ id: "a", account_id: aliceAccount, ...future })];
    tables.workspace_calendar_items = [
      { id: "1", user_id: alice, ical_uid: null, title: "Dentist", starts_at: "2027-01-12T15:30:00+00:00", ends_at: "2027-01-12T16:30:00+00:00", all_day: false },
      { id: "2", user_id: alice, ical_uid: null, title: "Later", starts_at: "2027-01-12T16:00:00+00:00", ends_at: "2027-01-12T17:00:00+00:00", all_day: false },
      { id: "3", user_id: bob, ical_uid: null, title: "Bob's secret", starts_at: "2027-01-12T15:00:00+00:00", ends_at: "2027-01-12T16:00:00+00:00", all_day: false },
    ];
    mocks.google.mockResolvedValue([
      { id: "google:a", title: "Standup", startsAt: "2027-01-12T14:45:00Z", endsAt: "2027-01-12T15:15:00Z", allDay: false },
      { id: "google:b", title: "Declined thing", startsAt: "2027-01-12T15:00:00Z", endsAt: "2027-01-12T16:00:00Z", allDay: false, declined: true },
      { id: "google:c", title: "Focus (free)", startsAt: "2027-01-12T15:00:00Z", endsAt: "2027-01-12T16:00:00Z", allDay: false, transparent: true },
    ]);
    const { invites } = await (await get(aliceMessage)).json();
    expect(invites[0].clashes.map((clash: Row) => clash.title)).toEqual(["Standup", "Dentist"]);
    expect(JSON.stringify(invites)).not.toContain("Bob's secret");
  });

  it("says nothing about the calendar when Google Calendar cannot be read", async () => {
    tables.email_calendar_invites = [invite({ id: "a", account_id: aliceAccount, ...future })];
    mocks.google.mockRejectedValue(new Error("timeout"));
    const response = await get(aliceMessage);
    expect(response.status).toBe(200);
    const { invites } = await response.json();
    expect(invites[0].calendar).toEqual({ state: "unknown" });
  });
});
