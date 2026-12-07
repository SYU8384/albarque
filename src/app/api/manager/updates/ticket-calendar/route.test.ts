import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  from: vi.fn(), fresh: vi.fn(), google: vi.fn(), sync: vi.fn(), link: vi.fn(), insert: vi.fn(), filters: vi.fn(),
}));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: Function) => (request: NextRequest) => handler({ id: "owner" }, request),
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: m.from, rpc: m.insert }) }));
vi.mock("@/lib/server/connected-update-source", () => ({
  getConnectedUpdateSource: m.fresh,
  updateData: async (query: PromiseLike<{ data: unknown }>) => (await query).data,
}));
vi.mock("@/lib/server/updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: m.google }));
vi.mock("@/lib/server/review-store", () => ({ syncApprovedProposalCalendarItems: m.sync }));
vi.mock("@/lib/server/workspace-mutation-store", () => ({
  applyWorkspaceMutationToRows: (user: string, mutation: { calendarItem: object }) => ({
    operation: "insert", row: { user_id: user, ...mutation.calendarItem },
  }),
  workspaceObjectSourceRefOperation: m.link,
}));

import { GET, POST } from "./route";

const id = "dbe11e95-941b-4e79-9688-223575bdf2a6";
const url = `https://example.test/api/manager/updates/ticket-calendar?id=${id}&kind=finding&userId=other`;
const post = (endsAt: string, revision = "v1", tentative?: boolean) =>
  new NextRequest(url, { method: "POST", body: JSON.stringify({ endsAt, revision, tentative }) });
const source = {
  version: "v1", document: {
    subject: "Your tickets for Candlelight",
    received_at: "2099-11-01T00:00:00Z",
    text_body: "2099-11-07 17:30 JST\n観世能楽堂",
    direction: "incoming",
  },
};
let finding: unknown;

beforeEach(() => {
  vi.resetAllMocks();
  finding = { sources: [{ type: "email", id: "source", version: "v1" }] };
  m.fresh.mockResolvedValue(source);
  m.google.mockResolvedValue([]);
  m.sync.mockResolvedValue([{ status: "synced" }]);
  m.insert.mockResolvedValue({ error: null });
  m.link.mockReturnValue({ operation: "upsert", table: "workspace_object_source_refs", row: {} });
  m.from.mockImplementation(table => {
    const data = table === "manager_update_findings" ? finding
      : table === "manager_proactive_settings" ? { time_zone: "Asia/Tokyo" } : [];
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { m.filters(table, column, value); return query; },
      is: () => query,
      in: () => query,
      not: () => query,
      maybeSingle: async () => ({ data }),
      then: (resolve: (result: unknown) => void) => resolve({ data }),
    };
    return query;
  });
});

it("reads the authenticated owner's finding and proposes the start and venue without writing", async () => {
  const response = await GET(new NextRequest(url));
  expect(await response.json()).toEqual({ suggestion: {
    title: "Candlelight", startsAt: "2099-11-07T08:30:00.000Z", timeZone: "Asia/Tokyo", location: "観世能楽堂",
  }, revision: "v1" });
  expect(m.filters).toHaveBeenCalledWith("manager_update_findings", "user_id", "owner");
  expect(m.fresh).toHaveBeenCalledWith("owner", "email", "source", expect.anything());
  expect(m.insert).not.toHaveBeenCalled();
});

it("withholds suggestions for missing or stale evidence and existing events", async () => {
  m.google.mockResolvedValueOnce([{ title: "Candlelight", startsAt: "2099-11-07T08:30:00.000Z" }]);
  expect(await (await GET(new NextRequest(url))).json()).toEqual({ suggestion: null, exists: true });
  m.fresh.mockResolvedValueOnce({ ...source, version: "newer" });
  expect(await (await GET(new NextRequest(url))).json()).toEqual({ suggestion: null });
  finding = null;
  expect(await (await GET(new NextRequest(url))).json()).toEqual({ suggestion: null });
  expect(m.insert).not.toHaveBeenCalled();
});

it("validates the end, fences a changed source and saves exactly the approved occurrence", async () => {
  expect((await POST(post("2099-11-07T07:30:00.000Z"))).status).toBe(400);
  expect((await POST(post("2099-11-07T10:00:00.000Z", "stale"))).status).toBe(409);
  m.fresh.mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, version: "changed" });
  expect((await POST(post("2099-11-07T10:00:00.000Z"))).status).toBe(409);
  expect(m.insert).not.toHaveBeenCalled();
  expect(await (await POST(post("2099-11-07T10:00:00.000Z"))).json()).toEqual({ saved: true, syncFailed: false });
  expect(m.insert).toHaveBeenCalledWith("om_apply_workspace_transaction_v2", {
    p_user_id: "owner",
    p_operations: [
      { operation: "insert", table: "workspace_calendar_items", row: expect.objectContaining({
        user_id: "owner", endsAt: "2099-11-07T10:00:00.000Z", id: expect.any(String),
      }) },
      { operation: "upsert", table: "workspace_object_source_refs", row: {} },
    ],
  });
  expect(m.link).toHaveBeenCalledOnce();
  expect(m.sync).toHaveBeenCalledOnce();
});


it("validates the exact tentative hour and writes its provenance in the event notes", async () => {
  expect((await POST(post("2099-11-07T09:31:00.000Z", "v1", true))).status).toBe(409);
  expect(m.insert).not.toHaveBeenCalled();
  expect(await (await POST(post("2099-11-07T09:30:00.000Z", "v1", true))).json())
    .toEqual({ saved: true, syncFailed: false });
  expect(m.insert.mock.calls[0][1].p_operations[0].row).toMatchObject({
    endsAt: "2099-11-07T09:30:00.000Z",
    notes: "Tentative end time. The email did not specify an end, so one hour was reserved.",
  });
});

it("saves only the confirmed correction with the existing owner and source fences", async () => {
  const reviewedEvent = { title: "Candlelight", startsAt: "2099-11-07T08:30:00.000Z", location: "Gloria Chapel" };
  const approval = (patch: object) => new NextRequest(url, { method: "POST", body: JSON.stringify({
    endsAt: "2099-11-07T09:30:00.000Z", revision: "v1", reviewedEvent, notes: "Approximately 60 minutes.", ...patch,
  }) });
  expect((await POST(approval({ revision: "stale" }))).status).toBe(409);
  expect((await POST(approval({ reviewedEvent: { ...reviewedEvent, startsAt: "tomorrow" } }))).status).toBe(400);
  expect((await POST(approval({ notes: "x".repeat(3001) }))).status).toBe(400);
  expect(m.insert).not.toHaveBeenCalled();
  expect((await POST(approval({}))).status).toBe(200);
  expect(m.insert.mock.calls[0][1].p_operations[0].row).toMatchObject({
    user_id: "owner", location: "Gloria Chapel", endsAt: "2099-11-07T09:30:00.000Z", notes: "Approximately 60 minutes.",
  });
  expect(m.link).toHaveBeenCalledOnce();
});

it("treats a concurrently created occurrence as already on the calendar", async () => {
  m.insert.mockResolvedValueOnce({ error: { message: "This event already exists. Refresh this review." } });
  expect(await (await POST(post("2099-11-07T10:00:00.000Z"))).json()).toEqual({ suggestion: null, exists: true });
  expect(m.sync).not.toHaveBeenCalled();
});
