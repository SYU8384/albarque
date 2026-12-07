import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, InboxMessageListItem, ReviewPacketSummary } from "@/lib/types";
import { announceCalendarReviewResolution } from "@/lib/calendar-review-client";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import { createTodaySourceLoader, type TodaySourceReads } from "./today-source-loader";

const start = new Date(2026, 10, 9, 12);
const proposal = (id: string) => ({ id, status: "pending", updatedAt: "2026-11-09T01:00:00Z", mutations: [] }) as unknown as ReviewPacketSummary;
const mail = (id: string) => ({ id }) as unknown as InboxMessageListItem;
// Today's history reader keeps only messages dated today (and unfinished ones), so fixtures carry a date.
const update = (id: string) => ({ id, role: "assistant", body: "", createdAt: new Date(2026, 10, 9, 9).toISOString() }) as unknown as ChatMessage;
const page = (...messages: ChatMessage[]) => ({ messages, nextCursor: null, conversationId: "feed", readAt: "2026-11-09T00:00:00Z" });

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

/** The shared in-memory transport's Today reads, with the helpers the tests use to see and steer them. */
function memoryReads() {
  const transport = createMemoryTransport({
    today: { proposals: [proposal("p1")], inbox: [mail("a"), mail("b")] },
    updates: {
      state: { conversationId: "feed", paused: false, readAt: "2026-11-09T00:00:00Z", unread: 0, dismissedEventIds: [], available: true },
      history: page(update("u1")),
    },
  });
  const calls = (name: string) => transport.callsOf("today." + name);
  const reject = (name: string, error: Error, once = false) => transport.respond("today." + name, () => Promise.reject(error), { once });
  const answer = (name: string, value: unknown, once = false) => transport.respond("today." + name, () => value, { once });
  return { transport, reads: transport.today as TodaySourceReads, calls, reject, answer };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let hidden: ReturnType<typeof vi.spyOn> | undefined;
let loader: ReturnType<typeof createTodaySourceLoader> | undefined;

function create(reads: TodaySourceReads) {
  loader = createTodaySourceLoader(reads);
  return loader;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  loader?.setControl(null);
  loader = undefined;
  hidden?.mockRestore();
  vi.useRealTimers();
});

describe("Today source loading", () => {
  it("makes no read until it is switched on, then reads every source once", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    await advance(300_000);
    expect(transport.calls).toHaveLength(0);

    today.setControl({ open: true });
    await advance(0);
    for (const name of ["proposals", "projects", "calendar", "inboxAll", "updatesState", "updatesHistory"] as const) {
      expect(calls(name), name).toHaveLength(1);
    }
    expect(calls("inboxFirstPage")).toHaveLength(0);
    const state = today.getSnapshot();
    expect(state.proposals.map(item => item.id)).toEqual(["p1"]);
    expect(state.inboxMessages.map(item => item.id)).toEqual(["a", "b"]);
    expect(state.updates?.messages.map(item => item.id)).toEqual(["u1"]);
    expect(Object.values(state.loading).some(Boolean)).toBe(false);
    expect(Object.values(state.failed).some(Boolean)).toBe(false);
  });

  it("goes quiet again when switched off", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    today.setControl(null);
    const before = calls("proposals").length + calls("updatesState").length;
    await advance(600_000);
    window.dispatchEvent(new Event("albarque:updates-changed"));
    window.dispatchEvent(new Event("email-conversation-changed"));
    await advance(0);
    expect(calls("proposals").length + calls("updatesState").length).toBe(before);
  });

  it("reports which source failed and leaves the others alone", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    reject("proposals", new Error("down"));
    answer("calendar", undefined);
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    const { failed, projects, inboxMessages } = today.getSnapshot();
    expect(failed).toMatchObject({ proposals: true, calendar: true, projects: false, inbox: "", updates: false });
    expect(projects).toEqual([]);
    expect(inboxMessages).toHaveLength(2);
  });
});

describe("Today refresh cadence", () => {
  it("marks each confirmed calendar review resolved before history reloads and keeps stale reads from reopening it", async () => {
    const { reads, answer } = memoryReads();
    const review = (id: string): ChatMessage => ({
      ...update(id),
      updateFinding: {
        id: id + "-finding",
        summary: "",
        significance: "",
        nextStep: "",
        urgent: false,
        dismissed: false,
        sources: [],
      },
    });
    const history = page(review("flight"), review("hotel"));
    answer("updatesHistory", history);
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);

    const pending = deferred<typeof history>();
    answer("updatesHistory", pending.promise);
    today.reload();
    await advance(0);
    const resolutions = () => today.getSnapshot().updates?.messages.map(message =>
      [message.id, message.updateFinding?.dismissed]);
    expect(resolutions()).toEqual([["flight", false], ["hotel", false]]);

    announceCalendarReviewResolution("flight-finding");
    expect(resolutions()).toEqual([["flight", true], ["hotel", false]]);
    pending.resolve(history);
    await advance(0);
    expect(resolutions()).toEqual([["flight", true], ["hotel", false]]);

    announceCalendarReviewResolution("hotel-finding");
    expect(resolutions()).toEqual([["flight", true], ["hotel", true]]);
  });

  it("refreshes only project attention when a handoff changes and ignores an older read", async () => {
    const { reads, calls, answer } = memoryReads();
    const today = create(reads);
    const first = deferred<Awaited<ReturnType<TodaySourceReads["projects"]>>>();
    answer("projects", first.promise, true);
    today.setControl({ open: true });
    await advance(0);

    const projects = [{ id: "updated-project" }] as Awaited<ReturnType<TodaySourceReads["projects"]>>;
    answer("projects", projects, true);
    today.refreshProjects();
    await advance(0);

    expect(today.getSnapshot().projects).toEqual(projects);
    expect(calls("projects")).toHaveLength(2);
    expect(calls("calendar")).toHaveLength(1);
    expect(calls("proposals")).toHaveLength(1);
    first.resolve([]);
    await advance(0);
    expect(today.getSnapshot().projects).toEqual(projects);
    expect(today.getSnapshot().loading.projects).toBe(false);
  });

  it("refreshes the sources every 90 seconds and Updates every 60 while Today is open", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    create(reads).setControl({ open: true });
    await advance(0);
    await advance(60_000);
    expect(calls("updatesState")).toHaveLength(2);
    expect(calls("proposals")).toHaveLength(1);
    await advance(30_000);
    expect(calls("proposals")).toHaveLength(2);
    // The source refresh does not read Updates; only the Updates clock does.
    expect(calls("updatesState")).toHaveLength(2);
  });

  it("waits 15 seconds before a closed Today reads, then reads only the first Inbox page", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    create(reads).setControl({ open: false });
    await advance(14_999);
    expect(calls("proposals")).toHaveLength(0);
    expect(calls("updatesState")).toHaveLength(0);
    await advance(1);
    expect(calls("proposals")).toHaveLength(1);
    expect(calls("inboxFirstPage")).toHaveLength(1);
    expect(calls("inboxAll")).toHaveLength(0);
    expect(calls("updatesState")).toHaveLength(1);
  });

  it("reads the Updates feed every 90 seconds, not 60, while Today is closed", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    create(reads).setControl({ open: false });
    await advance(15_000);
    await advance(60_000);
    expect(calls("updatesState")).toHaveLength(1);
    await advance(30_000);
    expect(calls("updatesState")).toHaveLength(2);
  });

  it("reads every Inbox page once Today opens, without rereading the other sources", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: false });
    await advance(15_000);
    expect(calls("inboxAll")).toHaveLength(0);
    today.setControl({ open: true });
    await advance(0);
    expect(calls("inboxAll")).toHaveLength(1);
    expect(calls("proposals")).toHaveLength(1);
  });

  it("polls the first Inbox page every 15 seconds only while realtime is down", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    await advance(15_000);
    expect(calls("inboxFirstPage")).toHaveLength(1);
    today.setRealtimeConnected(true);
    await advance(60_000);
    expect(calls("inboxFirstPage")).toHaveLength(1);
  });

  it("refreshes only the first Inbox page after a mailbox change", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    window.dispatchEvent(new Event("email-conversation-changed"));
    await advance(0);
    expect(calls("inboxFirstPage")).toHaveLength(1);
    expect(calls("inboxAll")).toHaveLength(1);
    expect(calls("proposals")).toHaveLength(1);
  });

  it("does not read anything on a timer or change event while the page is hidden", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    create(reads).setControl({ open: true });
    await advance(0);
    const counts = () => transport.calls.length;
    const before = counts();
    hidden!.mockReturnValue(true);
    await advance(180_000);
    window.dispatchEvent(new Event("albarque:updates-changed"));
    window.dispatchEvent(new Event("contextual-review-changed"));
    await advance(0);
    expect(counts()).toEqual(before);
  });

  it("moves the reference time every 30 seconds while open, and rereads the sources at midnight", async () => {
    vi.setSystemTime(new Date(2026, 10, 9, 23, 59, 40));
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    const first = today.getSnapshot().referenceTime.getTime();
    await advance(30_000);
    expect(today.getSnapshot().referenceTime.getTime()).toBe(first + 30_000);
    expect(today.getSnapshot().referenceTime.getDate()).toBe(10);
    expect(calls("proposals")).toHaveLength(2);
    expect(calls("updatesState")).toHaveLength(2);
  });

  it("rereads everything, Updates included, when asked", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    today.reload();
    await advance(0);
    expect(calls("proposals")).toHaveLength(2);
    expect(calls("updatesState")).toHaveLength(2);
  });
});

describe("Today failed and slow reads", () => {
  it("keeps a failed source's previous data until its next read succeeds", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    reject("proposals", new Error("down"), true);
    today.reload();
    await advance(0);
    expect(today.getSnapshot().proposals.map(item => item.id)).toEqual(["p1"]);
    expect(today.getSnapshot().failed.proposals).toBe(true);
    answer("proposals", [proposal("p2")], true);
    today.reload();
    await advance(0);
    expect(today.getSnapshot().proposals.map(item => item.id)).toEqual(["p2"]);
    expect(today.getSnapshot().failed.proposals).toBe(false);
  });

  it("replaces the previous snapshot only after every source has settled", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    const slow = deferred<never[]>();
    answer("calendar", slow.promise, true);
    answer("proposals", [proposal("p2")], true);
    today.reload();
    await advance(0);
    expect(today.getSnapshot().proposals.map(item => item.id)).toEqual(["p1"]);
    slow.resolve([]);
    await advance(0);
    expect(today.getSnapshot().proposals.map(item => item.id)).toEqual(["p2"]);
  });

  it("keeps the last Updates feed through a failure, then recovers", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    reject("updatesHistory", new Error("down"), true);
    await advance(60_000);
    expect(today.getSnapshot().updates?.messages.map(item => item.id)).toEqual(["u1"]);
    expect(today.getSnapshot().failed.updates).toBe(true);
    answer("updatesHistory", page(update("u2")), true);
    await advance(60_000);
    expect(today.getSnapshot().updates?.messages.map(item => item.id)).toEqual(["u2"]);
    expect(today.getSnapshot().failed.updates).toBe(false);
  });

  it("serializes a slow Updates read and follows it with one read for changes that arrived meanwhile", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    const slow = deferred<ReturnType<typeof page>>();
    answer("updatesHistory", slow.promise, true);
    await advance(60_000);
    expect(calls("updatesHistory")).toHaveLength(2);
    window.dispatchEvent(new Event("albarque:updates-changed"));
    window.dispatchEvent(new Event("albarque:updates-changed"));
    await advance(0);
    expect(calls("updatesHistory")).toHaveLength(2);
    answer("updatesHistory", page(update("fresh")), true);
    slow.resolve(page(update("stale")));
    await advance(0);
    expect(calls("updatesHistory")).toHaveLength(3);
    expect(today.getSnapshot().updates?.messages.map(item => item.id)).toEqual(["fresh"]);
  });

  it("clears the Updates feed when there is no conversation yet", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    answer("updatesState", { conversationId: "", readAt: "1970-01-01", dismissedEventIds: [] });
    const today = create(reads);
    today.setControl({ open: true });
    await advance(0);
    expect(today.getSnapshot().updates).toBeUndefined();
    expect(calls("updatesHistory")).toHaveLength(0);
  });
});

describe("Today pinned mail", () => {
  it("shows the saved snapshot, then the current message with its delivery copies kept", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    const saved = { id: "pin", deliveryCopies: [{ id: "pin" }, { id: "copy" }] } as unknown as InboxMessageListItem;
    const gate = deferred<InboxMessageListItem>();
    answer("emailDetail", gate.promise, true);
    const today = create(reads);
    today.setControl({ open: true });
    today.setPinned("pin", [saved]);
    await advance(0);
    expect(today.getSnapshot().pinnedEmails).toEqual([saved]);
    gate.resolve({ id: "pin", subject: "Current" } as unknown as InboxMessageListItem);
    await advance(0);
    expect(today.getSnapshot().pinnedEmails[0]).toMatchObject({ subject: "Current", deliveryCopies: saved.deliveryCopies });
  });

  it("reports a pinned refresh failure without dropping the saved snapshot", async () => {
    const { transport, reads, calls, reject, answer } = memoryReads();
    reject("emailDetail", new Error("gone"));
    const saved = { id: "pin" } as unknown as InboxMessageListItem;
    const today = create(reads);
    today.setControl({ open: true });
    today.setPinned("pin", [saved]);
    await advance(0);
    expect(today.getSnapshot().failed.inbox).toBe("pinned");
    expect(today.getSnapshot().pinnedEmails).toEqual([saved]);
  });
});
