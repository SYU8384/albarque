import ICAL from "ical.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Responding to an invite (step 7d). The fake database applies each query's own filters to rows of
 * two users, so a missing user scope shows up as a leaked or changed row, not as a missed mock call.
 */

vi.mock("./user-data-keys", () => ({ encryptForUser: async (_user: string, text: string) => `enc:${text}` }));
vi.mock("./mail-senders", () => ({
  requireMailSender: async (account: { email: string; aliases?: string[] }, requested: string) => {
    if (requested.toLowerCase() === account.email.toLowerCase() || account.aliases?.includes(requested.toLowerCase())) return requested.toLowerCase();
    throw new Error("not a sender");
  },
}));
vi.mock("./mail-accounts", () => ({
  loadMailAccount: vi.fn(),
  // Read-only consent lives in encrypted credentials; the fixture marks it in plain text.
  mailAccountReadOnly: (account: { encrypted_credentials?: string | null }) => account.encrypted_credentials === "read-only",
}));

import {
  applySentCalendarReply,
  buildCalendarInviteReply,
  calendarReplyEnvelope,
  calendarReplyForDraft,
  createCalendarInviteResponseDraft,
  inviteResponseUnavailableReason,
  removeCancelledInviteFromCalendar,
  type CalendarReplyInvite,
} from "./calendar-invite-reply";
import { EmailServiceConflictError, EmailServiceNotFoundError } from "./email-service-types";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const alice = "5a178c96-b455-4bb2-8f8b-71633dd928af";
const bob = "0c1f6f43-8b52-4d7f-9a43-58fcbd2a1e60";
const aliceAccount = "a1a1a1a1-0000-4000-8000-000000000001";
const bobAccount = "b2b2b2b2-0000-4000-8000-000000000002";
const aliceMessage = "33ed2228-d510-4340-8327-b04520c5a4c8";
const bobMessage = "8d1e9a52-6f2b-4b51-9f0e-2a4f7f0c3b11";
const aliceInvite = "11111111-1111-4111-8111-111111111111";
const bobInvite = "22222222-2222-4222-8222-222222222222";

function fakeDb(tables: Tables) {
  const writes: Array<{ table: string; op: "insert" | "update"; row: Row; filters: [string, unknown][] }> = [];
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let pending: { op: "insert" | "update"; row: Row } | null = null;
    const matches = () => (tables[table] ?? []).filter(row => filters.every(([key, value]) =>
      Array.isArray(value) ? value.includes(row[key]) : row[key] === value));
    const apply = () => {
      if (!pending) return matches();
      writes.push({ table, op: pending.op, row: pending.row, filters: [...filters] });
      if (pending.op === "insert") {
        const row = { id: crypto.randomUUID(), updated_at: "2026-12-06T00:00:00Z", ...pending.row };
        (tables[table] ??= []).push(row);
        return [row];
      }
      const changed = matches();
      for (const row of changed) Object.assign(row, pending.row);
      return changed;
    };
    const result = () => ({ data: apply(), error: null });
    const chain = {
      select: () => chain,
      insert: (row: Row) => { pending = { op: "insert", row }; return chain; },
      update: (row: Row) => { pending = { op: "update", row }; return chain; },
      eq: (key: string, value: unknown) => { filters.push([key, value]); return chain; },
      in: (key: string, values: unknown[]) => { filters.push([key, values]); return chain; },
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => Promise.resolve({ data: apply()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: apply()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
    };
    return chain;
  };
  return { db: { from } as never, writes };
}

function inviteRow(overrides: Row = {}): Row {
  return {
    id: aliceInvite, user_id: alice, account_id: aliceAccount, message_id: aliceMessage, ical_uid: "sync-42@example.org",
    recurrence_id: null, sequence: 3, method: "REQUEST", status: "CONFIRMED", summary: "Design review",
    starts_at: "2027-01-12T15:00:00+00:00", ends_at: "2027-01-12T16:00:00+00:00", all_day: false, rrule: null,
    location: "Room 4", organizer_email: "lead@example.org", organizer_name: "Lead, Design",
    attendee_email: "alice@example.org", attendee_name: "Alice", partstat: "NEEDS-ACTION",
    ...overrides,
  };
}

function account(overrides: Row = {}) {
  return {
    id: aliceAccount, user_id: alice, email: "alice@example.org", provider: "outlook", transport: "graph",
    status: "connected", enabled: true, encrypted_credentials: "fixture", aliases: [],
    ...overrides,
  } as never;
}

function tablesFor(): Tables {
  return {
    email_calendar_invites: [
      inviteRow(),
      inviteRow({ id: bobInvite, user_id: bob, account_id: bobAccount, message_id: bobMessage, attendee_email: "bob@example.org" }),
    ],
    email_messages: [
      { id: aliceMessage, user_id: alice, account_id: aliceAccount, provider: "outlook" },
      { id: bobMessage, user_id: bob, account_id: bobAccount, provider: "imap" },
    ],
    email_drafts: [],
    workspace_calendar_items: [],
  };
}

const parse = (text: string) => new ICAL.Component(ICAL.parse(text));

beforeEach(() => { vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("buildCalendarInviteReply", () => {
  const now = new Date("2026-12-06T09:30:00Z");

  it("answers as the invited attendee with the invite's UID and SEQUENCE", () => {
    const text = buildCalendarInviteReply(inviteRow() as unknown as CalendarReplyInvite, "ACCEPTED", now);
    expect(text).toMatch(/\r\n$/);
    expect(text.split("\r\n").every(line => !line.includes("\n"))).toBe(true);
    const calendar = parse(text);
    expect(calendar.getFirstPropertyValue("method")).toBe("REPLY");
    expect(calendar.getFirstPropertyValue("prodid")).toContain("Albarque");
    const events = calendar.getAllSubcomponents("vevent");
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event.getFirstPropertyValue("uid")).toBe("sync-42@example.org");
    expect(event.getFirstPropertyValue("sequence")).toBe(3);
    expect(event.getFirstPropertyValue("dtstamp")?.toString()).toBe("2026-12-06T09:30:00Z");
    expect(event.getFirstPropertyValue("dtstart")?.toString()).toBe("2027-01-12T15:00:00Z");
    expect(event.getFirstPropertyValue("summary")).toBe("Design review");
    expect(event.hasProperty("recurrence-id")).toBe(false);
    const organizer = event.getFirstProperty("organizer")!;
    expect(organizer.getFirstValue()).toBe("mailto:lead@example.org");
    expect(organizer.getParameter("cn")).toBe("Lead, Design");
    const attendees = event.getAllProperties("attendee");
    expect(attendees).toHaveLength(1);
    expect(attendees[0].getFirstValue()).toBe("mailto:alice@example.org");
    expect(attendees[0].getParameter("partstat")).toBe("ACCEPTED");
    expect(attendees[0].getParameter("cn")).toBe("Alice");
  });

  it.each([["TENTATIVE"], ["DECLINED"]] as const)("sends PARTSTAT %s", partstat => {
    const event = parse(buildCalendarInviteReply(inviteRow() as unknown as CalendarReplyInvite, partstat, now)).getFirstSubcomponent("vevent")!;
    expect(event.getFirstProperty("attendee")!.getParameter("partstat")).toBe(partstat);
  });

  it("names one changed occurrence by RECURRENCE-ID, as a time or as a date", () => {
    const timed = parse(buildCalendarInviteReply(inviteRow({ recurrence_id: "2027-01-19T15:00:00.000Z" }) as unknown as CalendarReplyInvite, "ACCEPTED", now));
    expect(timed.getFirstSubcomponent("vevent")!.getFirstPropertyValue("recurrence-id")?.toString()).toBe("2027-01-19T15:00:00Z");
    const allDay = parse(buildCalendarInviteReply(inviteRow({ recurrence_id: "2027-01-19", all_day: true, starts_at: "2027-01-12T00:00:00+00:00", ends_at: "2027-01-13T00:00:00+00:00" }) as unknown as CalendarReplyInvite, "ACCEPTED", now));
    const event = allDay.getFirstSubcomponent("vevent")!;
    expect(event.getFirstPropertyValue("recurrence-id")?.toString()).toBe("2027-01-19");
    expect(event.getFirstPropertyValue("dtstart")?.toString()).toBe("2027-01-12");
  });

  it("keeps hostile text inside its value", () => {
    const text = buildCalendarInviteReply(inviteRow({
      summary: "Review\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:mallory@example.org",
      attendee_name: "Alice\nX-INJECTED:1",
    }) as unknown as CalendarReplyInvite, "DECLINED", now);
    const event = parse(text).getFirstSubcomponent("vevent")!;
    expect(event.getAllProperties("attendee")).toHaveLength(1);
    expect(event.getFirstProperty("attendee")!.getParameter("partstat")).toBe("DECLINED");
    expect(event.hasProperty("x-injected")).toBe(false);
  });

  it("refuses an invite without an organizer or without this mailbox as attendee", () => {
    expect(() => buildCalendarInviteReply(inviteRow({ organizer_email: null }) as unknown as CalendarReplyInvite, "ACCEPTED", now)).toThrow(EmailServiceConflictError);
    expect(() => buildCalendarInviteReply(inviteRow({ attendee_email: null }) as unknown as CalendarReplyInvite, "ACCEPTED", now)).toThrow(EmailServiceConflictError);
  });

  it("writes the reply mail's subject and body like calendar clients do", () => {
    expect(calendarReplyEnvelope(inviteRow() as unknown as CalendarReplyInvite, "TENTATIVE")).toEqual({
      subject: "Tentative: Design review", text: "Alice has tentatively accepted this invitation.",
    });
  });
});

describe("inviteResponseUnavailableReason", () => {
  const now = Date.parse("2026-12-06T00:00:00Z");
  const reason = (row: Row, acct: unknown = account()) => inviteResponseUnavailableReason(inviteRow(row) as unknown as CalendarReplyInvite, acct as never, now);

  it("offers a response from a connected, sending account", () => {
    expect(reason({})).toBeNull();
  });

  it("never offers a response from a read-only Outlook account", () => {
    expect(reason({}, account({ encrypted_credentials: "read-only" }))).toBe("read_only");
  });

  it("explains every other case", () => {
    expect(reason({ method: "CANCEL" })).toBe("cancelled");
    expect(reason({ status: "CANCELLED" })).toBe("cancelled");
    expect(reason({ attendee_email: null })).toBe("not_invited");
    expect(reason({ organizer_email: null })).toBe("no_organizer");
    expect(reason({ organizer_email: "alice@example.org" })).toBe("organizer");
    expect(reason({ starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T11:00:00Z" })).toBe("ended");
    expect(reason({ starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T11:00:00Z", rrule: "FREQ=WEEKLY" })).toBeNull();
    expect(reason({ account_id: null }, null)).toBe("no_account");
    expect(reason({}, account({ enabled: false }))).toBe("account_unavailable");
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    expect(reason({})).toBe("no_account");
  });
});

describe("createCalendarInviteResponseDraft", () => {
  const load = (acct: unknown) => vi.fn(async () => acct as never);

  it("prepares a reply to the organizer from the invited address, without sending it", async () => {
    const tables = tablesFor();
    const { db } = fakeDb(tables);
    const result = await createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "accepted", db, loadAccount: load(account()) });
    expect(tables.email_drafts).toHaveLength(1);
    const draft = tables.email_drafts[0];
    expect(result.draftId).toBe(draft.id);
    expect(draft).toMatchObject({
      user_id: alice, message_id: aliceMessage, account_id: aliceAccount, provider: "outlook",
      draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "ACCEPTED",
      to_email: "lead@example.org", to_emails: ["lead@example.org"], cc_emails: [], bcc_emails: [],
      from_email: "alice@example.org", subject: "Accepted: Design review", state: "draft",
      suggested_reply: "enc:Alice has accepted this invitation.",
    });
  });

  it("reuses the open RSVP draft when the user changes their answer before it is sent", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "open", user_id: alice, message_id: aliceMessage, draft_kind: "calendar_reply", state: "draft", calendar_response: "ACCEPTED" });
    const { db } = fakeDb(tables);
    const result = await createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "declined", db, loadAccount: load(account()) });
    expect(result.draftId).toBe("open");
    expect(tables.email_drafts).toHaveLength(1);
    expect(tables.email_drafts[0]).toMatchObject({ calendar_response: "DECLINED", subject: "Declined: Design review" });
  });

  it("refuses while the previous answer is still being sent", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "busy", user_id: alice, message_id: aliceMessage, draft_kind: "calendar_reply", state: "sending" });
    const { db } = fakeDb(tables);
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "declined", db, loadAccount: load(account()) }))
      .rejects.toThrow("still being sent");
  });

  it("refuses a read-only account and writes nothing", async () => {
    const tables = tablesFor();
    const { db, writes } = fakeDb(tables);
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "accepted", db, loadAccount: load(account({ encrypted_credentials: "read-only" })) }))
      .rejects.toThrow(/read-only/);
    expect(writes).toHaveLength(0);
  });

  it("does not let one user answer another user's invite", async () => {
    const tables = tablesFor();
    const { db, writes } = fakeDb(tables);
    const loadAccount = load(account());
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: bobMessage, inviteId: bobInvite, response: "accepted", db, loadAccount }))
      .rejects.toBeInstanceOf(EmailServiceNotFoundError);
    // Bob's invite id under Alice's message is not found either.
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: bobInvite, response: "accepted", db, loadAccount }))
      .rejects.toBeInstanceOf(EmailServiceNotFoundError);
    // An account that is not the user's is never used to send.
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "accepted", db, loadAccount: load(account({ user_id: bob })) }))
      .rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(writes).toHaveLength(0);
    expect(loadAccount).not.toHaveBeenCalledWith(alice, bobAccount);
  });

  it("rejects an unknown answer and malformed ids", async () => {
    const { db } = fakeDb(tablesFor());
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: aliceMessage, inviteId: aliceInvite, response: "maybe", db, loadAccount: load(account()) }))
      .rejects.toBeInstanceOf(EmailServiceConflictError);
    await expect(createCalendarInviteResponseDraft({ userId: alice, messageId: "x", inviteId: aliceInvite, response: "accepted", db, loadAccount: load(account()) }))
      .rejects.toBeInstanceOf(EmailServiceNotFoundError);
  });
});

describe("calendarReplyForDraft", () => {
  it("builds the REPLY from the invite as it is when the send runs", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "TENTATIVE" });
    (tables.email_calendar_invites[0] as Row).sequence = 4;
    const { db } = fakeDb(tables);
    const part = await calendarReplyForDraft(alice, "d1", db, new Date("2026-12-06T10:00:00Z"));
    expect(part).toMatchObject({ method: "REPLY", filename: "invite.ics" });
    const event = parse(part.content).getFirstSubcomponent("vevent")!;
    expect(event.getFirstPropertyValue("sequence")).toBe(4);
    expect(event.getFirstProperty("attendee")!.getParameter("partstat")).toBe("TENTATIVE");
  });

  it("sends nothing for an event cancelled during the undo window", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "ACCEPTED" });
    (tables.email_calendar_invites[0] as Row).method = "CANCEL";
    const { db } = fakeDb(tables);
    await expect(calendarReplyForDraft(alice, "d1", db)).rejects.toThrow("cancelled");
  });

  it("never builds from another user's draft", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: bob, draft_kind: "calendar_reply", calendar_invite_id: bobInvite, calendar_response: "ACCEPTED" });
    const { db } = fakeDb(tables);
    await expect(calendarReplyForDraft(alice, "d1", db)).rejects.toBeInstanceOf(EmailServiceConflictError);
  });
});

describe("applySentCalendarReply", () => {
  function writer() {
    return { create: vi.fn(async () => undefined), update: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
  }

  it("records Accept on the invite and adds the event to the calendar with its UID", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "ACCEPTED" });
    const { db } = fakeDb(tables);
    const items = writer();
    await applySentCalendarReply(alice, "d1", db, { writer: items, now: new Date("2026-12-06T10:00:00Z") });
    expect(tables.email_calendar_invites[0]).toMatchObject({ partstat: "ACCEPTED", partstat_dtstamp: "2026-12-06T10:00:00.000Z" });
    expect(tables.email_calendar_invites[1]).toMatchObject({ partstat: "NEEDS-ACTION" });
    expect(items.create).toHaveBeenCalledWith(alice, expect.objectContaining({
      title: "Design review", startsAt: "2027-01-12T15:00:00.000Z", endsAt: "2027-01-12T16:00:00.000Z",
      allDay: false, location: "Room 4", icalUid: "sync-42@example.org", notes: "",
    }));
  });

  it("updates the item a previous answer created, and marks Maybe as tentative", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "TENTATIVE" });
    tables.workspace_calendar_items.push({ id: "bob-item", user_id: bob, ical_uid: "sync-42@example.org" }, { id: "alice-item", user_id: alice, ical_uid: "sync-42@example.org" });
    const { db } = fakeDb(tables);
    const items = writer();
    await applySentCalendarReply(alice, "d1", db, { writer: items });
    expect(items.create).not.toHaveBeenCalled();
    expect(items.update).toHaveBeenCalledWith(alice, "alice-item", expect.objectContaining({ notes: expect.stringContaining("Tentative") }));
  });

  it("removes only the user's own item on Decline", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "DECLINED" });
    tables.workspace_calendar_items.push({ id: "bob-item", user_id: bob, ical_uid: "sync-42@example.org" }, { id: "alice-item", user_id: alice, ical_uid: "sync-42@example.org" });
    const { db } = fakeDb(tables);
    const items = writer();
    await applySentCalendarReply(alice, "d1", db, { writer: items });
    expect(items.remove).toHaveBeenCalledTimes(1);
    expect(items.remove).toHaveBeenCalledWith(alice, "alice-item");
  });

  it("never reports a failure after the reply was sent", async () => {
    const tables = tablesFor();
    tables.email_drafts.push({ id: "d1", user_id: alice, draft_kind: "calendar_reply", calendar_invite_id: aliceInvite, calendar_response: "ACCEPTED" });
    const { db } = fakeDb(tables);
    const items = writer();
    items.create.mockRejectedValue(new Error("calendar down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(applySentCalendarReply(alice, "d1", db, { writer: items })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("removeCancelledInviteFromCalendar", () => {
  it("removes the user's item for a cancelled event only", async () => {
    const tables = tablesFor();
    tables.workspace_calendar_items.push({ id: "bob-item", user_id: bob, ical_uid: "sync-42@example.org" }, { id: "alice-item", user_id: alice, ical_uid: "sync-42@example.org" });
    const { db } = fakeDb(tables);
    const remove = vi.fn(async () => undefined);
    await expect(removeCancelledInviteFromCalendar(alice, aliceMessage, aliceInvite, db, { remove })).rejects.toBeInstanceOf(EmailServiceConflictError);
    (tables.email_calendar_invites[0] as Row).method = "CANCEL";
    await expect(removeCancelledInviteFromCalendar(alice, aliceMessage, aliceInvite, db, { remove })).resolves.toEqual({ removed: 1 });
    expect(remove).toHaveBeenCalledWith(alice, "alice-item");
    await expect(removeCancelledInviteFromCalendar(alice, bobMessage, bobInvite, db, { remove })).rejects.toBeInstanceOf(EmailServiceNotFoundError);
  });
});
