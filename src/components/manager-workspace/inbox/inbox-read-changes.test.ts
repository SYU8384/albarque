import { describe, expect, it, vi } from "vitest";
import type { InboxMessageListItem } from "@/lib/types";
import { InboxReadState } from "../inbox-read-state";
import { createInboxReadChanges, type InboxReadChangePorts } from "./inbox-read-changes";

function message(id: string, overrides: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return { id, sender: "Sender <s@example.com>", subject: id, preview: "", receivedAt: "2026-11-01T00:00:00.000Z",
    workflowState: "important", isUnread: true, ...overrides } as InboxMessageListItem;
}
const grouped = () => message("a", { deliveryCopies: [
  { id: "a1", accountId: "x", isUnread: true, workflowState: "important" },
  { id: "a2", accountId: "y", isUnread: true, workflowState: "important" },
] });

function setup(overrides: Partial<InboxReadChangePorts> = {}) {
  const readState = new InboxReadState();
  const log: string[] = [];
  const ports: InboxReadChangePorts = {
    readState,
    fenceCaches: () => { log.push("fence"); },
    reconcilePages: () => { log.push("reconcile"); },
    refresh: () => { log.push("refresh"); },
    refreshCategoryCounts: () => { log.push("counts"); },
    adjustCategoryUnread: (target, delta) => { log.push(`category ${target.id} ${delta}`); },
    holdRealtimeEcho: id => { log.push(`hold ${id}`); },
    releaseRealtimeEcho: id => { log.push(`release ${id}`); },
    saveOpened: vi.fn(async () => ({ openedAt: "2026-11-21T00:00:00.000Z" })),
    saveReadState: vi.fn(async () => ({})),
    reportOpenFailed: () => { log.push("report"); },
    ...overrides,
  };
  return { readState, log, ports, changes: createInboxReadChanges(ports) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the User choosing read or unread", () => {
  it("applies the choice on screen before saving, saves every grouped copy, then refreshes", async () => {
    const { changes, readState, log, ports } = setup();
    ports.saveReadState = vi.fn(async () => { log.push("save"); return {}; });
    await changes.change(grouped(), false);
    expect(ports.saveReadState).toHaveBeenCalledWith("mark_read", ["a1", "a2"]);
    expect(log).toEqual(["fence", "reconcile", "save", "fence", "reconcile", "refresh", "counts"]);
    expect(readState.mutations.get("a1")).toMatchObject({ isUnread: false, succeeded: true });
    expect(readState.mutations.get("a2")).toMatchObject({ isUnread: false, succeeded: true });
  });

  it("asks to mark unread when the choice is unread", async () => {
    const { changes, ports } = setup();
    await changes.change(message("a", { isUnread: false }), true);
    expect(ports.saveReadState).toHaveBeenCalledWith("mark_unread", ["a"]);
  });

  it("waits for an automatic open that is still saving before it applies its own choice", async () => {
    let finishOpen!: () => void;
    const { changes, readState, log, ports } = setup();
    ports.saveOpened = vi.fn(() => new Promise<{ openedAt: string }>(resolve => { finishOpen = () => resolve({ openedAt: "o" }); }));
    changes.open(message("a"));
    const explicit = changes.change(message("a"), true);
    await settle();
    expect(ports.saveReadState).not.toHaveBeenCalled();
    finishOpen();
    await explicit;
    expect(ports.saveReadState).toHaveBeenCalledWith("mark_unread", ["a"]);
    expect(readState.mutations.get("a")).toMatchObject({ isUnread: true });
    expect(log.indexOf("refresh")).toBeGreaterThan(-1);
  });

  it("rolls back only the copies that were not updated, and reports the failure", async () => {
    const { changes, readState, ports } = setup();
    ports.saveReadState = vi.fn(async () => ({ errors: [{ messageId: "a2" }] }));
    await expect(changes.change(grouped(), false)).rejects.toThrow("Some email copies could not be updated");
    expect(readState.mutations.get("a1")).toMatchObject({ isUnread: false, succeeded: true });
    expect(readState.mutations.get("a2")).toMatchObject({ isUnread: true, succeeded: false });
  });

  it("treats skipped copies as not updated", async () => {
    const { changes, readState, ports } = setup();
    ports.saveReadState = vi.fn(async () => ({ skipped: ["a1"] }));
    await expect(changes.change(grouped(), false)).rejects.toThrow();
    expect(readState.mutations.get("a1")).toMatchObject({ succeeded: false });
  });

  it("rolls everything back when the request fails, and still refreshes", async () => {
    const { changes, readState, log, ports } = setup();
    ports.saveReadState = vi.fn(async () => { throw new Error("offline"); });
    await expect(changes.change(grouped(), false)).rejects.toThrow("offline");
    expect(readState.mutations.get("a1")).toMatchObject({ isUnread: true, succeeded: false });
    expect(readState.mutations.get("a2")).toMatchObject({ isUnread: true, succeeded: false });
    expect(log.slice(-2)).toEqual(["refresh", "counts"]);
  });

  it("does nothing once the Inbox is gone", async () => {
    const { changes, readState, log, ports } = setup();
    readState.active = false;
    await changes.change(message("a"), false);
    expect(ports.saveReadState).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("skips the settling work and the refresh when the Inbox goes away during the save", async () => {
    const { changes, readState, log, ports } = setup();
    ports.saveReadState = vi.fn(async () => { readState.active = false; return {}; });
    await changes.change(message("a"), false);
    expect(log).toEqual(["fence", "reconcile"]);
  });
});

describe("opening a message", () => {
  it("marks it read on screen, holds the realtime echo, saves, then settles with the server's time and refreshes", async () => {
    const { changes, readState, log, ports } = setup();
    changes.open(message("a"));
    expect(log).toEqual(["category a -1", "fence", "reconcile", "hold a"]);
    expect(ports.saveOpened).toHaveBeenCalledWith("a");
    expect(readState.pending.has("a")).toBe(true);
    await settle();
    expect(readState.mutations.get("a")).toMatchObject({ isUnread: false, succeeded: true, openedAt: "2026-11-21T00:00:00.000Z" });
    expect(readState.pending.has("a")).toBe(false);
    expect(log.slice(-4)).toEqual(["fence", "reconcile", "refresh", "counts"]);
  });

  it("leaves a message that is already read, or already being saved, alone", async () => {
    const { changes, ports } = setup();
    changes.open(message("read", { isUnread: false }));
    changes.open(message("a"));
    changes.open(message("a"));
    expect(ports.saveOpened).toHaveBeenCalledTimes(1);
  });

  it("keeps the opened message listed only while an unread-only view is active", async () => {
    const view = setup({ retainOpenedKey: () => "unread" });
    view.changes.open(message("a"));
    expect(view.readState.keepOpenedRows({ messages: [message("a")] } as never, { messages: [] } as never, "unread").messages.map(m => m.id)).toEqual(["a"]);
    const plain = setup({ retainOpenedKey: () => null });
    plain.changes.open(message("a"));
    expect(plain.readState.keepOpenedRows({ messages: [message("a")] } as never, { messages: [] } as never, "unread").messages).toEqual([]);
  });

  it("opens only the unread copies of a grouped message", async () => {
    const { changes, ports } = setup();
    const copies = grouped();
    copies.deliveryCopies![1] = { ...copies.deliveryCopies![1], isUnread: false };
    changes.open(copies);
    expect(ports.saveOpened).toHaveBeenCalledTimes(1);
    expect(ports.saveOpened).toHaveBeenCalledWith("a1");
  });

  it("puts everything back and tells the User when the save fails", async () => {
    const { changes, readState, log, ports } = setup();
    ports.saveOpened = vi.fn(async () => { throw new Error("offline"); });
    changes.open(message("a"));
    await settle();
    expect(readState.mutations.get("a")).toMatchObject({ isUnread: true, succeeded: false });
    expect(log).toEqual(["category a -1", "fence", "reconcile", "hold a", "fence", "release a", "category a 1", "reconcile", "report", "refresh", "counts"]);
    expect(readState.pending.has("a")).toBe(false);
  });

  it("stays quiet when the Inbox is gone before the save finishes", async () => {
    const { changes, readState, log, ports } = setup();
    ports.saveOpened = vi.fn(async () => { readState.active = false; throw new Error("offline"); });
    changes.open(message("a"));
    await settle();
    expect(log).toEqual(["category a -1", "fence", "reconcile", "hold a"]);
  });

  it("does not report a failure that a newer choice has already replaced", async () => {
    const { changes, readState, log, ports } = setup();
    let fail!: () => void;
    ports.saveOpened = vi.fn(() => new Promise<{ openedAt: string }>((_, reject) => { fail = () => reject(new Error("offline")); }));
    changes.open(message("a"));
    readState.begin(message("a"), true);
    fail();
    await settle();
    expect(log).not.toContain("report");
  });
});
