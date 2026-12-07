// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  shared:vi.fn(), getSource: vi.fn(), settings: vi.fn(), check: vi.fn(), suggest: vi.fn(), sync: vi.fn(), updateData: vi.fn(),
  mutationRows: vi.fn(), sourceLink: vi.fn(), rpc: vi.fn(),
}));
vi.mock("./shared-update-actions",()=>({readSharedUpdateActions:m.shared}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/server/connected-update-source", () => ({ getConnectedUpdateSource: m.getSource, updateData: m.updateData }));
vi.mock("@/lib/server/calendar-gaps", () => ({ calendarGapMailColumns: "id", calendarGapSettings: m.settings, checkCalendarGaps: m.check }));
vi.mock("@/lib/server/calendar-gap-evidence", () => ({ calendarGapSuggestion: m.suggest }));
vi.mock("@/lib/ticket-calendar", () => ({ ticketCalendarSuggestion: m.suggest }));
vi.mock("@/lib/server/review-store", () => ({ syncApprovedProposalCalendarItems: m.sync }));
vi.mock("@/lib/server/workspace-mutation-store", () => ({ applyWorkspaceMutationToRows: m.mutationRows, workspaceObjectSourceRefOperation: m.sourceLink }));
import { reviewCommitmentCalendar } from "./commitment-calendar-review";

const id = "11111111-1111-4111-8111-111111111111";
const start = "2026-11-20T10:00:00.000Z";
const oneHour = "2026-11-20T11:00:00.000Z";
const suggestion = { title: "Concert", startsAt: start, location: "Hall" };
const chain: Record<string, unknown> = new Proxy({}, { get: (_t, prop) => prop === "then" ? undefined : () => chain });
const db = { rpc: m.rpc, from: () => chain } as never;
const review = (approval?: Record<string, unknown>, kind = "email") => reviewCommitmentCalendar("owner", { id, kind }, db, approval);
beforeEach(() => {
  vi.clearAllMocks();
  m.shared.mockResolvedValue([]);
  m.getSource.mockResolvedValue({ version: "v1", document: { subject: "Ticket", text_body: "body", direction: "incoming", received_at: "2026-11-01" } });
  m.settings.mockResolvedValue({ time_zone: "UTC" });
  m.updateData.mockResolvedValue({ id, triage_disposition: "inbox" });
  m.suggest.mockReturnValue(suggestion);
  m.check.mockResolvedValue(["missing"]);
  m.mutationRows.mockReturnValue({ operation: "insert", row: { title: "Concert" } });
  m.sourceLink.mockReturnValue({ operation: "insert", table: "workspace_object_source_refs" });
  m.rpc.mockResolvedValue({ error: null });
  m.sync.mockResolvedValue([{ status: "synced" }]);
});

describe("reviewCommitmentCalendar", () => {
  it("rejects malformed or unsupported source references", async () => {
    expect((await reviewCommitmentCalendar("owner", { id: "nope", kind: "email" }, db)).status).toBe(400);
    expect((await reviewCommitmentCalendar("owner", { id, kind: "other" }, db)).status).toBe(400);
  });
  it("offers a suggestion with the source revision when nothing is approved", async () => {
    expect(await review()).toEqual({ status: 200, body: { suggestion, revision: "v1" } });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("returns no suggestion for outgoing mail or a changed source version", async () => {
    m.getSource.mockResolvedValue({ version: "v1", document: { direction: "outgoing" } });
    expect((await review()).body).toEqual({ suggestion: null });
  });
  it("reports an existing calendar event instead of a suggestion and a lookup failure as 503", async () => {
    m.check.mockResolvedValue(["exists"]);
    expect((await review()).body).toEqual({ suggestion: null, exists: true });
    m.check.mockResolvedValue(["unavailable"]);
    expect((await review()).status).toBe(503);
  });
  it("requires the reviewed source revision and a valid end after the start", async () => {
    expect((await review({ revision: "stale", endsAt: oneHour })).status).toBe(409);
    expect((await review({ revision: "v1", endsAt: "2026-11-20T09:00:00.000Z" })).status).toBe(400);
    expect((await review({ revision: "v1" })).status).toBe(400);
  });
  it("refuses a tentative end that is not exactly one hour after the start", async () => {
    expect((await review({ revision: "v1", endsAt: "2026-11-20T12:00:00.000Z", tentative: true })).status).toBe(409);
  });
  it("saves one linked Calendar Item and records the localized tentative note", async () => {
    const outcome = await review({ revision: "v1", endsAt: oneHour, tentative: true, locale: "en", notes: "Bring ID" });
    expect(outcome).toEqual({ status: 200, body: { saved: true, syncFailed: false } });
    expect(m.mutationRows.mock.calls[0][1].calendarItem).toMatchObject({ title: "Concert", endsAt: oneHour, notes: expect.stringContaining("Tentative end time") });
    expect(m.mutationRows.mock.calls[0][1].calendarItem.notes).toContain("Bring ID");
    expect(m.sourceLink).toHaveBeenCalledWith("owner", expect.objectContaining({ objectType: "calendar_item" }), { emailMessageId: id });
    expect(m.rpc).toHaveBeenCalledWith("om_apply_workspace_transaction_v2", expect.objectContaining({ p_user_id: "owner" }));
  });
  it("saves an all-day placeholder without an end time and notes that the time is unconfirmed", async () => {
    m.suggest.mockReturnValue({ ...suggestion, allDay: true });
    const outcome = await review({ revision: "v1", locale: "en" });
    expect(outcome).toEqual({ status: 200, body: { saved: true, syncFailed: false } });
    const item = m.mutationRows.mock.calls[0][1].calendarItem;
    expect(item).toMatchObject({ title: "Concert", startsAt: start, allDay: true, notes: expect.stringContaining("no confirmed time") });
    expect(item).not.toHaveProperty("endsAt");
  });
  it("still requires the reviewed revision for an all-day placeholder", async () => {
    m.suggest.mockReturnValue({ ...suggestion, allDay: true });
    expect((await review({ revision: "stale" })).status).toBe(409);
  });
  it("derives a stable Calendar Item ID so a repeated approval is idempotent", async () => {
    await review({ revision: "v1", endsAt: oneHour });
    await review({ revision: "v1", endsAt: oneHour });
    expect(m.mutationRows.mock.calls[0][1].id).toBe(m.mutationRows.mock.calls[1][1].id);
  });
  it("treats a duplicate save as already existing and surfaces sync failure", async () => {
    m.rpc.mockResolvedValue({ error: { message: "This event already exists. Refresh this review." } });
    expect((await review({ revision: "v1", endsAt: oneHour })).body).toEqual({ suggestion: null, exists: true });
    m.rpc.mockResolvedValue({ error: null }); m.sync.mockResolvedValue([{ status: "failed" }]);
    expect((await review({ revision: "v1", endsAt: oneHour })).body).toEqual({ saved: true, syncFailed: true });
  });
  it("fails when the source changed between review and save", async () => {
    m.getSource.mockResolvedValueOnce({ version: "v1", document: { direction: "incoming" } }).mockResolvedValueOnce({ version: "v2", document: {} });
    expect((await review({ revision: "v1", endsAt: oneHour })).status).toBe(409);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

it.each(["review","dismissed"])("prevents a stale direct-calendar save from bypassing a %s proposal",async state=>{
 m.shared.mockResolvedValue([{kind:"calendar",state,proposalId:"canonical",startsAt:start}]);
 const result=await review({revision:"v1",endsAt:oneHour});
 expect(result.status).toBe(409);expect(result.body.proposalId).toBe("canonical");expect(m.rpc).not.toHaveBeenCalled();
});
it("permits a genuinely different occurrence after an earlier action",async()=>{
 m.shared.mockResolvedValue([{kind:"calendar",state:"dismissed",proposalId:"old",startsAt:"2026-10-20T10:00:00Z"}]);
 expect((await review({revision:"v1",endsAt:oneHour})).body.saved).toBe(true);
});
