import { describe, expect, it } from "vitest";
import type { InboxMessageListItem } from "@/lib/types";
import { InboxReadState } from "../inbox-read-state";
import { createInboxMessageCommands, type InboxMessageCommandPorts } from "./inbox-message-commands";

function message(id: string, overrides: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return { id, sender: "Sender <s@example.com>", subject: id, preview: "", receivedAt: "2026-11-01T00:00:00.000Z",
    workflowState: "important", isUnread: false, ...overrides } as InboxMessageListItem;
}

function setup(overrides: Partial<InboxMessageCommandPorts<string>> = {}, saved: InboxMessageListItem = message("a", { workflowState: "done" })) {
  const readState = new InboxReadState();
  const log: string[] = [];
  const pending = new Set<string>();
  const ports: InboxMessageCommandPorts<string> = {
    readState,
    isPinPending: id => pending.has(id),
    setPinPending: (id, value) => { if (value) pending.add(id); else pending.delete(id); log.push(`pin-pending ${id} ${value}`); },
    captureLayout: () => { log.push("capture-layout"); },
    applyMarker: (_message, command) => { log.push(`apply-marker ${command}`); return command === "pin" || command === "unpin" ? null : "marker-snapshot"; },
    removeMessages: ids => { log.push(`remove ${ids.join(",")}`); return "remove-snapshot"; },
    restore: snapshot => { log.push(`restore ${snapshot}`); },
    restorePin: target => { log.push(`restore-pin ${target.id}`); },
    statusLeavesView: () => true,
    send: async (target, command) => { log.push(`send ${target.id} ${command}`); return saved; },
    holdRealtimeEcho: id => { log.push(`hold ${id}`); },
    reconcileMarker: result => { log.push(`reconcile-marker ${result.id}`); },
    mergeStatusResult: (target, result, headId) => { log.push(`merge ${target.id} ${result.workflowState} ${headId}`); },
    clearCache: () => { log.push("clear-cache"); },
    reloadInBackground: () => { log.push("reload-background"); },
    ...overrides,
  };
  return { readState, log, pending, ports, commands: createInboxMessageCommands(ports) };
}

describe("flagging and unflagging a message", () => {
  it("shows the marker, sends the command, then clears the cache and reloads without a status merge", async () => {
    const { commands, log } = setup();
    const result = await commands.run(message("a"), "flag");
    expect(result?.id).toBe("a");
    expect(log).toEqual(["apply-marker flag", "send a flag", "clear-cache", "reload-background"]);
  });

  it("puts the lists back and rethrows when the send fails", async () => {
    const { commands, log } = setup({ send: async () => { throw new Error("offline"); } });
    await expect(commands.run(message("a"), "unflag")).rejects.toThrow("offline");
    expect(log).toEqual(["apply-marker unflag", "restore marker-snapshot"]);
  });
});

describe("pinning and unpinning a message", () => {
  it("guards the pin, captures the layout, sends, holds the realtime echo and reconciles the marker", async () => {
    const { commands, log, pending } = setup();
    await commands.run(message("a"), "pin");
    expect(log).toEqual(["capture-layout", "pin-pending a true", "apply-marker pin", "send a pin", "hold a", "reconcile-marker a", "pin-pending a false"]);
    expect(pending.size).toBe(0);
  });

  it("does nothing when a pin for the message is already being saved", async () => {
    const { commands, log, pending } = setup();
    pending.add("a");
    expect(await commands.run(message("a"), "unpin")).toBeUndefined();
    expect(log).toEqual([]);
    expect(pending.has("a")).toBe(true);
  });

  it("restores the pin, with the layout captured again, and releases the guard when the send fails", async () => {
    const { commands, log, pending } = setup({ send: async () => { throw new Error("offline"); } });
    await expect(commands.run(message("a"), "pin")).rejects.toThrow("offline");
    expect(log).toEqual(["capture-layout", "pin-pending a true", "apply-marker pin", "capture-layout", "restore-pin a", "pin-pending a false"]);
    expect(pending.size).toBe(0);
  });

  it("restores nothing and still releases the guard when the Inbox is gone before the send fails", async () => {
    const readState = new InboxReadState();
    const { commands, log } = setup({ readState, send: async () => { readState.active = false; throw new Error("gone"); } });
    await expect(commands.run(message("a"), "pin")).rejects.toThrow("gone");
    expect(log).toEqual(["capture-layout", "pin-pending a true", "apply-marker pin", "pin-pending a false"]);
  });
});

describe("moving a message to another status", () => {
  it("removes it from the view first when the status is outside it, sends, merges the result under the conversation head, then reloads", async () => {
    const { commands, log } = setup({}, message("a", { workflowState: "done", conversationHeadId: "head" }));
    await commands.run(message("a"), "archive");
    expect(log).toEqual(["remove a", "send a archive", "merge a done head", "clear-cache", "reload-background"]);
  });

  it("merges under the message's own id when it is not part of a conversation", async () => {
    const { commands, log } = setup();
    await commands.run(message("a"), "archive");
    expect(log).toContain("merge a done a");
  });

  it("keeps the message on screen until the save when asked to wait for it, and removes nothing", async () => {
    const { commands, log } = setup();
    await commands.run(message("a"), "archive", undefined, true);
    expect(log[0]).toBe("send a archive");
    expect(log).not.toContain("remove a");
  });

  it("changes nothing on screen first when the status stays in the view", async () => {
    const { commands, log } = setup({ statusLeavesView: () => false });
    await commands.run(message("a"), "archive");
    expect(log[0]).toBe("send a archive");
  });

  it("puts the message back when the send fails", async () => {
    const { commands, log } = setup({ send: async () => { throw new Error("offline"); } });
    await expect(commands.run(message("a"), "archive")).rejects.toThrow("offline");
    expect(log).toEqual(["remove a", "restore remove-snapshot"]);
  });

  it("has nothing to put back when nothing was changed first", async () => {
    const { commands, log } = setup({ statusLeavesView: () => false, send: async () => { throw new Error("offline"); } });
    await expect(commands.run(message("a"), "archive")).rejects.toThrow("offline");
    expect(log).toEqual([]);
  });
});

describe("a command that changes no status", () => {
  it("passes the status source through and skips the status merge", async () => {
    const sent: unknown[] = [];
    const source = message("source");
    const { commands, log } = setup({ send: async (target, command, statusSource) => { sent.push(statusSource); return target; } });
    await commands.run(message("a"), "add_to_work_queue", source);
    expect(sent).toEqual([source]);
    expect(log.filter(entry => entry.startsWith("merge"))).toEqual([]);
  });
});
