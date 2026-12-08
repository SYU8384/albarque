import { describe, expect, it, vi } from "vitest";
import type { BulkMessageActionBody, BulkMessageActionResult } from "@/lib/api/email-messages";
import type { InboxMessageListItem } from "@/lib/types";
import { InboxReadState } from "../inbox-read-state";
import { createInboxBulkActions, type InboxBulkActionPorts } from "./inbox-bulk-actions";

function message(id: string, overrides: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return { id, sender: "Sender <s@example.com>", subject: id, preview: "", receivedAt: "2026-11-01T00:00:00.000Z",
    workflowState: "important", isUnread: true, ...overrides } as InboxMessageListItem;
}
const grouped = () => message("g", { deliveryCopies: [
  { id: "g1", accountId: "x", isUnread: true, workflowState: "important" },
  { id: "g2", accountId: "y", isUnread: true, workflowState: "important" },
] });

type Notice = { tone: string; body: string; durationMs: number };

function setup(overrides: Partial<InboxBulkActionPorts<string>> = {}, result: BulkMessageActionResult = {}) {
  const readState = new InboxReadState();
  const log: string[] = [];
  const requests: Array<BulkMessageActionBody & { selection?: unknown }> = [];
  const notices: Notice[] = [];
  const visible = [message("a"), message("b"), grouped()];
  const ports: InboxBulkActionPorts<string> = {
    readState,
    selection: { mode: "ids", ids: new Set(["a", "b"]) },
    selectedCount: 2,
    busy: false,
    visibleMessages: visible,
    loadedMessages: () => visible,
    querySelection: () => ({ workflows: ["important"] }),
    confirmDestructive: vi.fn(() => true),
    statusLeavesView: () => true,
    applyReadState: action => { log.push(`apply-read ${action}`); return "read-snapshot"; },
    applyMarkerState: (action, ids) => { log.push(`apply-marker ${action} ${ids.join(",")}`); return "marker-snapshot"; },
    removeMessages: ids => { log.push(`remove ${ids.join(",")}`); return "remove-snapshot"; },
    restore: snapshot => { log.push(`restore ${snapshot}`); },
    fenceCaches: () => { log.push("fence"); },
    reconcilePages: () => { log.push("reconcile"); },
    save: async body => { requests.push(body); log.push("save"); return result; },
    setBusy: action => { log.push(`busy ${action}`); },
    clearSelection: () => { log.push("clear-selection"); },
    notify: notice => { notices.push(notice); },
    refreshExactCounts: async () => { log.push("exact-counts"); },
    clearCache: () => { log.push("clear-cache"); },
    reload: () => { log.push("reload"); },
    reloadInBackground: () => { log.push("reload-background"); },
    refreshCategoryCounts: () => { log.push("category-counts"); },
    ...overrides,
  };
  return { readState, log, requests, notices, ports, bulk: createInboxBulkActions(ports) };
}

describe("when a bulk action does not start", () => {
  it("does nothing with no selection, or while another bulk action is running", async () => {
    const none = setup({ selectedCount: 0 });
    await none.bulk.run("flag");
    const busy = setup({ busy: true });
    await busy.bulk.run("flag");
    expect(none.requests).toEqual([]);
    expect(busy.requests).toEqual([]);
    expect(none.log).toEqual([]);
  });

  it("does nothing for a whole-query selection unless the action is read or unread", async () => {
    const { bulk, requests, log } = setup({ selection: { mode: "query", excludedIds: new Set() }, selectedCount: 40 });
    await bulk.run("delete");
    await bulk.run("flag");
    expect(requests).toEqual([]);
    expect(log).toEqual([]);
  });

  it("stops when the User declines a destructive action, and sends it confirmed when they accept", async () => {
    const declined = setup({ confirmDestructive: vi.fn(() => false) });
    await declined.bulk.run("delete");
    expect(declined.requests).toEqual([]);
    expect(declined.log).toEqual([]);
    const accepted = setup();
    await accepted.bulk.run("mark_spam");
    expect(accepted.ports.confirmDestructive).toHaveBeenCalledWith(2);
    expect(accepted.requests[0]).toMatchObject({ action: "mark_spam", messageIds: ["a", "b"], confirmed: true });
  });
});

describe("a flag, pin or similar marker action", () => {
  it("shows the marker first, saves the named messages, then reports, clears the selection and reloads", async () => {
    const { bulk, log, requests, notices } = setup({}, { updated: ["a", "b"], updatedCount: 2 });
    await bulk.run("flag");
    expect(requests).toEqual([{ action: "flag", messageIds: ["a", "b"], confirmed: undefined }]);
    expect(log).toEqual(["apply-marker flag a,b", "busy flag", "save", "clear-selection", "clear-cache", "reload", "category-counts", "busy null"]);
    expect(notices).toEqual([{ tone: "success", body: "2 emails updated.", durationMs: 4000 }]);
  });

  it("says email, not emails, for a single update", async () => {
    const { bulk, notices } = setup({}, { updated: ["a"] });
    await bulk.run("pin");
    expect(notices[0].body).toBe("1 email updated.");
  });

  it("puts the lists back and keeps the marker only on the messages that changed, when some were not updated", async () => {
    const { bulk, log, notices } = setup({}, { updated: ["a"], errors: [{ messageId: "b", error: "no" }] });
    await bulk.run("flag");
    expect(log.slice(0, 5)).toEqual(["apply-marker flag a,b", "busy flag", "save", "restore marker-snapshot", "apply-marker flag a"]);
    expect(notices[0]).toMatchObject({ tone: "warning", body: "1 email updated." });
  });

  it("restores the lists and rethrows when the request fails, and the action stops being busy", async () => {
    const { bulk, log } = setup({ save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("unflag")).rejects.toThrow("offline");
    expect(log).toEqual(["apply-marker unflag a,b", "busy unflag", "restore marker-snapshot", "busy null"]);
  });
});

describe("moving messages to another status", () => {
  it("removes them from the view first when the status is not in it", async () => {
    const { bulk, log } = setup({ statusLeavesView: () => true }, { updated: ["a", "b"] });
    await bulk.run("move_done");
    expect(log.slice(0, 3)).toEqual(["remove a,b", "busy move_done", "save"]);
  });

  it("changes nothing on screen first when the status is in the view, and has nothing to put back", async () => {
    const { bulk, log } = setup({ statusLeavesView: () => false, save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("move_waiting")).rejects.toThrow("offline");
    expect(log).toEqual(["busy move_waiting", "busy null"]);
  });

  it("puts the messages back when the request fails", async () => {
    const { bulk, log } = setup({ save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("move_fyi")).rejects.toThrow("offline");
    expect(log).toEqual(["remove a,b", "busy move_fyi", "restore remove-snapshot", "busy null"]);
  });
});

describe("a bulk read or unread change", () => {
  it("names every copy of a grouped message, shows the change first, then refreshes exact counts instead of reloading", async () => {
    const { bulk, log, requests, readState } = setup({ selection: { mode: "ids", ids: new Set(["a", "g"]) } }, { updated: ["a", "g1", "g2"] });
    await bulk.run("mark_read");
    expect(requests[0]).toMatchObject({ action: "mark_read", messageIds: ["a", "g1", "g2"] });
    expect(log).toEqual(["fence", "apply-read mark_read", "reconcile", "busy mark_read", "save", "fence", "reconcile",
      "clear-selection", "exact-counts", "category-counts", "busy null"]);
    for (const id of ["a", "g1", "g2"]) expect(readState.mutations.get(id)).toMatchObject({ isUnread: false, succeeded: true });
  });

  it("rolls back only the copies the server did not update", async () => {
    const { bulk, readState, notices } = setup({ selection: { mode: "ids", ids: new Set(["a", "b"]) } },
      { updated: ["a"], errors: [{ messageId: "b", error: "no" }] });
    await bulk.run("mark_unread");
    expect(readState.mutations.get("a")).toMatchObject({ isUnread: true, succeeded: true });
    expect(readState.mutations.get("b")).toMatchObject({ succeeded: false });
    expect(notices[0].tone).toBe("warning");
  });

  it("sends a whole-query selection as the view and the exclusions, with no message ids", async () => {
    const { bulk, requests } = setup({ selection: { mode: "query", excludedIds: new Set(["b"]) }, selectedCount: 40 });
    await bulk.run("mark_read");
    expect(requests[0].messageIds).toBeUndefined();
    expect(requests[0].selection).toEqual({ mode: "query", query: { workflows: ["important"] }, excludedMessageIds: ["b"] });
  });

  it("warns, rather than failing, when the exact counts cannot be refreshed", async () => {
    const { bulk, notices } = setup({ refreshExactCounts: async () => { throw new Error("slow"); } });
    await bulk.run("mark_read");
    expect(notices.at(-1)).toEqual({ tone: "warning", durationMs: 6000,
      body: "Read state was updated, but exact counts could not be refreshed: slow" });
  });

  it("settles every copy as failed, reloads, and rethrows when the request fails", async () => {
    const { bulk, readState, log } = setup({ save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("mark_read")).rejects.toThrow("offline");
    expect(readState.mutations.get("a")).toMatchObject({ succeeded: false });
    expect(readState.mutations.get("b")).toMatchObject({ succeeded: false });
    expect(log.slice(-5)).toEqual(["busy mark_read", "fence", "reconcile", "reload-background", "busy null"]);
  });

  it("waits for saves that are still in flight, and starts from the original state of a copy whose last save failed", async () => {
    let finish!: () => void;
    const { bulk, readState, requests } = setup({ selection: { mode: "ids", ids: new Set(["a"]) } });
    const failed = readState.begin(message("a", { isUnread: false }), true);
    readState.settle(failed, false);
    readState.pending.set("a", new Promise<void>(resolve => { finish = resolve; }));
    const run = bulk.run("mark_read");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests).toEqual([]);
    finish();
    await run;
    expect(requests).toHaveLength(1);
    expect(readState.mutations.get("a")?.message).toMatchObject({ isUnread: false });
  });
});

describe("when the Inbox goes away", () => {
  it("stays quiet if it goes away during the save", async () => {
    const readState = new InboxReadState();
    const { bulk, log, notices } = setup({ readState, save: async () => { readState.active = false; return {}; } });
    await bulk.run("flag");
    expect(notices).toEqual([]);
    expect(log).toEqual(["apply-marker flag a,b", "busy flag"]);
  });

  it("neither restores nor clears busy if it goes away while the request fails", async () => {
    const readState = new InboxReadState();
    const { bulk, log } = setup({ readState, save: async () => { readState.active = false; throw new Error("gone"); } });
    await bulk.run("flag");
    expect(log).toEqual(["apply-marker flag a,b", "busy flag"]);
  });
});

describe("snoozing selected conversations", () => {
  const until = "2026-12-06T09:00:00.000Z";
  it("does nothing without a time", async () => {
    const { bulk, log, requests } = setup();
    await bulk.run("snooze");
    expect(requests).toEqual([]);
    expect(log).toEqual([]);
  });

  it("takes them out of the view first and sends the time", async () => {
    const { bulk, log, requests } = setup({ snoozeLeavesView: () => true }, { updated: ["a", "b"] });
    await bulk.run("snooze", { until });
    expect(requests[0]).toMatchObject({ action: "snooze", messageIds: ["a", "b"], until });
    expect(log.slice(0, 3)).toEqual(["remove a,b", "busy snooze", "save"]);
  });

  it("puts them back when the request fails", async () => {
    const { bulk, log } = setup({ snoozeLeavesView: () => true, save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("snooze", { until })).rejects.toThrow("offline");
    expect(log).toEqual(["remove a,b", "busy snooze", "restore remove-snapshot", "busy null"]);
  });

  it("unsnoozes from the Snoozed view without a time", async () => {
    const { bulk, requests } = setup({ snoozeLeavesView: () => true }, { updated: ["a", "b"] });
    await bulk.run("unsnooze");
    expect(requests[0]).toMatchObject({ action: "unsnooze", messageIds: ["a", "b"] });
    expect(requests[0]).not.toHaveProperty("until");
  });
});

describe("muting selected conversations", () => {
  it("takes them out of a view that hides archived mail before saving", async () => {
    const { bulk, log, requests } = setup({ statusLeavesView: status => status === "done" }, { updated: ["a", "b"] });
    await bulk.run("mute");
    expect(requests[0]).toMatchObject({ action: "mute", messageIds: ["a", "b"] });
    expect(log.slice(0, 3)).toEqual(["remove a,b", "busy mute", "save"]);
  });

  it("takes them out of the Snoozed view, because muting ends a snooze", async () => {
    const { bulk, log } = setup({ statusLeavesView: () => false, snoozeLeavesView: action => action === "unsnooze" }, { updated: ["a", "b"] });
    await bulk.run("mute");
    expect(log[0]).toBe("remove a,b");
  });

  it("keeps them in a view that shows archived mail, and never moves rows on unmute", async () => {
    const kept = setup({ statusLeavesView: () => false }, { updated: ["a", "b"] });
    await kept.bulk.run("mute");
    expect(kept.log).not.toContain("remove a,b");
    const unmuted = setup({}, { updated: ["a", "b"] });
    await unmuted.bulk.run("unmute");
    expect(unmuted.log).not.toContain("remove a,b");
    expect(unmuted.requests[0]).toMatchObject({ action: "unmute", messageIds: ["a", "b"] });
  });

  it("puts them back when the request fails", async () => {
    const { bulk, log } = setup({ save: async () => { throw new Error("offline"); } });
    await expect(bulk.run("mute")).rejects.toThrow("offline");
    expect(log).toEqual(["remove a,b", "busy mute", "restore remove-snapshot", "busy null"]);
  });
});

describe("adding or removing a category", () => {
  it("sends the category with the named messages, keeps them on screen, then reloads", async () => {
    const { bulk, requests, log } = setup({}, { updatedCount: 2 });
    await bulk.run("add_category", { labelId: "label-1" });
    expect(requests).toEqual([{ action: "add_category", messageIds: ["a", "b"], labelId: "label-1" }]);
    expect(log.some(entry => entry.startsWith("remove"))).toBe(false);
    expect(log).toContain("reload");
  });

  it("does nothing without a category", async () => {
    const { bulk, requests } = setup();
    await bulk.run("remove_category");
    expect(requests).toEqual([]);
  });
});
