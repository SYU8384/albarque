// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ run: vi.fn(), allowed: vi.fn(), calendar: vi.fn() }));
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: mocks.run }));
vi.mock("./ai-capabilities", () => ({ aiTemporarilyUnavailable: async () => false, canRunAiJob: mocks.allowed }));
vi.mock("./updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.calendar }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("inject db"); } }));
import { googleContextSources, learnRecurringContext, parseRecurringEntities, type ContextSource } from "./recurring-context";

const now = new Date("2026-11-08T12:00:00Z");
const source = (id: string, at: string, body = "Meeting with Aya at Hollin Research Group"): ContextSource => ({
  id, at, body, kind: id.startsWith("chat") ? "chat" : "calendar", scope: id, hash: id,
});
const sources = [source("chat:1", "2026-10-25T10:00:00Z"), source("calendar:2", "2026-11-01T10:00:00Z"), source("chat:3", "2026-11-07T10:00:00Z")];
const entity = (kind = "person", label = "Aya", selected = sources) => ({ kind, label, evidence: selected.map(s => ({ sourceId: s.id, quote: s.body })) });
const parse = (entities: unknown[], rows = sources) => parseRecurringEntities(JSON.stringify({ entities }), rows, now);

describe("recurring context evidence", () => {
  it.each([["person", "Aya"], ["organization", "Hollin Research Group"], ["event", "Meeting with Aya"]])("learns a repeatedly evidenced %s", (kind, label) => {
    expect(parse([entity(kind, label)])).toHaveLength(1);
  });
  it("does not count duplicate reads or repeated mentions on one date", () => {
    expect(parse([entity("person", "Aya", [sources[0], sources[0]])])).toEqual([]);
    const rows = sources.map(s => ({ ...s, at: sources[0].at }));
    expect(parse([entity("person", "Aya", rows)], rows)).toEqual([]);
  });
  it("requires independent conversations or calendar records", () => {
    const rows = sources.map(s => ({ ...s, scope: "one-chat" }));
    expect(parse([entity("person", "Aya", rows)], rows)).toEqual([]);
  });
  it("does not turn future instances of a series into an established routine", () => {
    const rows = sources.map((s, index) => ({ ...s, at: `2026-12-${10 + index}T10:00:00Z` }));
    expect(parse([entity("event", "Meeting with Aya", rows)], rows)).toEqual([]);
  });
  it("requires three dates spanning a week for activities", () => {
    expect(parse([entity("event", "Meeting with Aya", sources.slice(0, 2))])).toEqual([]);
    const rows = sources.map((s, index) => ({ ...s, at: `2026-11-0${index + 1}T10:00:00Z` }));
    expect(parse([entity("event", "Meeting with Aya", rows)], rows)).toEqual([]);
  });
  it("preserves exact multilingual names without guessing aliases", () => {
    const rows = sources.map(s => ({ ...s, body: "桜庭大学で林さんとの研究会" }));
    expect(parse([entity("organization", "桜庭大学", rows)], rows)?.[0].label).toBe("桜庭大学");
    expect(parse([entity("person", "Wen Lin", rows)], rows)).toBeNull();
  });
  it.each(["Meeting with Aya — password is abc", "Maybe meeting with Aya", "Meeting with Aya was cancelled", "Meeting with Aya for therapy"])('withholds unsafe or uncertain sources: %s', body => {
    const rows = sources.map(s => ({ ...s, body }));
    expect(parse([entity("person", "Aya", rows)], rows)).toBeNull();
  });
  it("refuses fabricated, foreign-owner and nonliteral evidence", () => {
    expect(parse([{ ...entity(), evidence: [{ sourceId: "foreign", quote: sources[0].body }] }])).toBeNull();
    expect(parse([{ ...entity(), evidence: [{ sourceId: sources[0].id, quote: "Aya is my adviser" }] }])).toBeNull();
  });
  it("deduplicates literal entities while keeping different entity kinds distinct", () => {
    expect(parse([entity(), entity()])).toHaveLength(1);
    expect(parse([entity(), entity("organization", "Aya")])).toHaveLength(2);
  });
  it("counts dates in UTC rather than treating different offsets as different days", () => {
    const rows = [source("chat:a", "2026-11-01T01:00:00+09:00"), source("chat:b", "2026-10-31T23:00:00Z")];
    expect(parse([entity("person", "Aya", rows)], rows)).toEqual([]);
  });
  it("excludes declined, transparent, future and sync-owned Google copies", () => {
    const events = [{ id: "google:1", title: "Aya", startsAt: sources[0].at },
      { id: "google:2", title: "Aya", startsAt: sources[0].at, declined: true },
      { id: "google:3", title: "Aya", startsAt: sources[0].at, transparent: true },
      { id: "google:4", title: "Aya", startsAt: "2026-12-01" }];
    expect(googleContextSources(events as never, now).map(s => s.id)).toEqual(["google:1"]);
  });
  it("canonicalizes provider ordering before selecting the bounded recent evidence", () => {
    const events = [{ id: "google:old", title: "Aya", startsAt: sources[0].at }, { id: "google:new", title: "Aya", startsAt: sources[2].at }];
    expect(googleContextSources(events as never, now)).toEqual(googleContextSources([...events].reverse() as never, now));
    expect(googleContextSources(events as never, now)[0].id).toBe("google:new");
  });
});

describe("durable learning worker", () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.allowed.mockResolvedValue(true); mocks.calendar.mockResolvedValue(undefined);
    mocks.run.mockResolvedValue({ reply: JSON.stringify({ entities: [entity()] }), citations: [], proposedMutations: [] });
  });
  function database(snapshot = { sources, contacts: [], memories: [] }) {
    return { rpc: vi.fn(async (name: string) => ({ data: name === "om_claim_recurring_context"
      ? [{ user_id: "owner", token: "lease", snapshot }] : { memories: 1, proposals: 1 }, error: null })) };
  }
  it("passes only validated selections to lease-fenced publication", async () => {
    const db = database(); await learnRecurringContext(db as never, now);
    expect(db.rpc).toHaveBeenLastCalledWith("om_finish_recurring_context", expect.objectContaining({
      p_user_id: "owner", p_token: "lease", p_entities: [entity()], p_failed: false,
    }));
    expect(mocks.run.mock.calls[0][2]).toMatchObject({ disableTools: true, maxInferenceAttempts: 1, automaticInference: { source: "recurring-context" } });
  });
  it("performs no inference for an owner without AI access", async () => {
    mocks.allowed.mockResolvedValue(false); const db = database(); await learnRecurringContext(db as never, now);
    expect(mocks.run).not.toHaveBeenCalled(); expect(mocks.calendar).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenLastCalledWith("om_finish_recurring_context", expect.objectContaining({ p_entities: [] }));
  });
  it("returns without work when nothing is due", async () => {
    const db = { rpc: vi.fn().mockResolvedValue({ data: [], error: null }) };
    expect(await learnRecurringContext(db as never, now)).toEqual([]); expect(mocks.run).not.toHaveBeenCalled();
  });
  it("records a durable failure without publishing unsupported output", async () => {
    mocks.run.mockResolvedValue({ reply: "garbage", proposedMutations: [] }); const db = database();
    expect(await learnRecurringContext(db as never, now)).toEqual([{ ok: false }]);
    expect(db.rpc).toHaveBeenLastCalledWith("om_finish_recurring_context", expect.objectContaining({ p_entities: [], p_failed: true }));
  });
  it("does not publish when Google evidence changes during inference", async () => {
    mocks.calendar.mockResolvedValueOnce([{ id: "google:1", title: "Aya", startsAt: sources[0].at }]).mockResolvedValueOnce([]);
    const db = database(); await learnRecurringContext(db as never, now);
    expect(db.rpc).toHaveBeenLastCalledWith("om_finish_recurring_context", expect.objectContaining({ p_failed: true }));
  });
  it("does not send secret source messages to the model", async () => {
    const db = database({ sources: [...sources, source("chat:secret", sources[0].at, "password super-private")], contacts: [], memories: [] });
    await learnRecurringContext(db as never, now);
    expect(mocks.run.mock.calls[0][2].backgroundPrompt).not.toContain("super-private");
  });
  it("skips paid inference when the source and external-calendar fingerprints are unchanged", async () => {
    const { createHash } = await import("node:crypto");
    const db = database();
    const original = db.rpc.getMockImplementation()!;
    db.rpc.mockImplementation(async name => {
      const response = await original(name);
      if (name === "om_claim_recurring_context" && Array.isArray(response.data)) Object.assign(response.data[0], {
        // Reviewed: MD5 here is a content fingerprint, not a secret.
        // nosemgrep: albarque-weak-hash-for-secret
        last_input: { unchangedSnapshot: true, googleHash: createHash("md5").update("").digest("hex") },
      });
      return response;
    });
    await learnRecurringContext(db as never, now);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenLastCalledWith("om_finish_recurring_context", expect.objectContaining({ p_entities: [], p_failed: false }));
  });
});
