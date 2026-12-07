import { describe, expect, it } from "vitest";
import type { InboxMessageListItem } from "@/lib/types";
import { createInboxTriageSaves, type InboxTriageSavePorts } from "./inbox-triage-saves";

const message = (id: string, overrides: Partial<InboxMessageListItem> = {}) =>
  ({ id, sender: "Sender <s@example.com>", subject: id, preview: "", isUnread: false, ...overrides }) as InboxMessageListItem;

function setup(overrides: Partial<InboxTriageSavePorts> = {}, saved: unknown = message("a")) {
  const log: string[] = [];
  const ports: InboxTriageSavePorts = {
    save: async (id, update) => { log.push(`save ${id} ${JSON.stringify(update)}`); return saved as never; },
    clearCache: () => { log.push("clear-cache"); },
    reloadInBackground: () => { log.push("reload"); },
    mergeSavedLabels: (target, result) => { log.push(`merge ${target.id} ${(result as InboxMessageListItem).id}`); },
    categoryFilterActive: () => false,
    ...overrides,
  };
  return { log, saves: createInboxTriageSaves(ports) };
}

describe("saving a label change", () => {
  it("merges the saved labels on screen, with no reload when nothing about the list can have changed", async () => {
    const { saves, log } = setup();
    const result = await saves.save(message("a"), { addLabelIds: ["l1"] });
    expect(result).toMatchObject({ id: "a" });
    expect(log).toEqual(['save a {"addLabelIds":["l1"]}', "clear-cache", "merge a a"]);
  });

  it("treats removing a label the same way", async () => {
    const { saves, log } = setup();
    await saves.save(message("a"), { removeLabelIds: ["l1"] });
    expect(log).toEqual(['save a {"removeLabelIds":["l1"]}', "clear-cache", "merge a a"]);
  });

  it("also reloads when a category filter is on, because the message may move in or out of the list", async () => {
    const { saves, log } = setup({ categoryFilterActive: () => true });
    await saves.save(message("a"), { addLabelIds: ["l1"] });
    expect(log.slice(-2)).toEqual(["merge a a", "reload"]);
  });

  it("also reloads when the message is unread, because the category unread counts move", async () => {
    const { saves, log } = setup();
    await saves.save(message("a", { isUnread: true }), { addLabelIds: ["l1"] });
    expect(log.slice(-2)).toEqual(["merge a a", "reload"]);
  });
});

describe("saving another kind of triage change", () => {
  it("reloads instead of merging", async () => {
    const { saves, log } = setup();
    await saves.save(message("a"), { priority: "high" } as never);
    expect(log).toEqual(['save a {"priority":"high"}', "clear-cache", "reload"]);
  });

  it("reloads instead of merging when the save returns nothing to merge", async () => {
    const { saves, log } = setup({}, null);
    expect(await saves.save(message("a"), { addLabelIds: ["l1"] })).toBeUndefined();
    expect(log).toEqual(['save a {"addLabelIds":["l1"]}', "clear-cache", "reload"]);
  });

  it("changes nothing on screen when the save fails", async () => {
    const log: string[] = [];
    const { saves } = setup({ save: async () => { throw new Error("offline"); }, clearCache: () => { log.push("clear-cache"); } });
    await expect(saves.save(message("a"), { addLabelIds: ["l1"] })).rejects.toThrow("offline");
    expect(log).toEqual([]);
  });
});
