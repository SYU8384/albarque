import { describe, expect, it, vi } from "vitest";
import type { PendingEmailDraft } from "@/lib/types";
import { createInboxDraftActions, type InboxDraftActionPorts } from "./inbox-draft-actions";
import { EMAIL_SEND_SETTLED_EVENT } from "@/lib/email-send-events";

const draft = (id: string, overrides: Partial<PendingEmailDraft> = {}) => ({ id, suggestedReply: "Reply", toEmail: "a@example.com", ...overrides }) as PendingEmailDraft;
const source = (id: string, drafts: PendingEmailDraft[]) => ({ id, drafts });

function setup(overrides: Partial<InboxDraftActionPorts> = {}) {
  const log: string[] = [];
  const updaters: Array<(value: PendingEmailDraft) => PendingEmailDraft> = [];
  const ports: InboxDraftActionPorts = {
    updatePendingText: (id, text) => { log.push(`pending-text ${id} ${text}`); },
    updatePendingReplyMode: (id, mode) => { log.push(`pending-mode ${id} ${mode}`); },
    savePending: vi.fn(async () => true),
    rejectPending: vi.fn(async () => true),
    sendPending: vi.fn(async () => true),
    updateShownDraft: (id, updater) => { log.push(`update-shown ${id}`); updaters.push(updater); },
    removeShownDraft: (id, options) => { log.push(`remove-shown ${id} collapse=${options.collapse}`); },
    candidateSources: () => [],
    mergeSavedDraft: (id, saved) => { log.push(`merge ${id} ${saved.id}`); },
    closeCompose: () => { log.push("close-compose"); },
    notifyDraftSaved: () => { log.push("notify-saved"); },
    clearCache: () => { log.push("clear-cache"); },
    reload: () => { log.push("reload"); },
    ...overrides,
  };
  return { log, updaters, ports, actions: createInboxDraftActions(ports) };
}

describe("editing a draft", () => {
  it("updates the workspace's draft, then everywhere the Inbox shows it, with the new text", () => {
    const { actions, log, updaters } = setup();
    actions.changeText("d1", "Edited");
    expect(log).toEqual(["pending-text d1 Edited", "update-shown d1"]);
    expect(updaters[0](draft("d1"))).toMatchObject({ id: "d1", suggestedReply: "Edited" });
  });

  it("does the same for the reply mode", () => {
    const { actions, log, updaters } = setup();
    actions.changeReplyMode("d1", "reply_all");
    expect(log).toEqual(["pending-mode d1 reply_all", "update-shown d1"]);
    expect(updaters[0](draft("d1", { suggestedReply: "kept" }))).toMatchObject({ replyMode: "reply_all", suggestedReply: "kept" });
  });
});

describe("saving, rejecting and sending a draft", () => {
  it("passes the text and recipients to the workspace, then removes the draft and collapses its row and offers Drafts", async () => {
    const { actions, log, ports } = setup();
    const recipients = { to: ["b@example.com"] } as never;
    expect(await actions.save("d1", "Final", recipients)).toBe(true);
    expect(ports.savePending).toHaveBeenCalledWith("d1", "Final", recipients);
    expect(log).toEqual(["remove-shown d1 collapse=true", "notify-saved"]);
  });

  it("changes nothing in the Inbox when the workspace did not save, reject or send it", async () => {
    const { actions, log } = setup({ savePending: async () => false, rejectPending: async () => false, sendPending: async () => false });
    expect(await actions.save("d1", "x")).toBe(false);
    expect(await actions.reject("d1")).toBe(false);
    expect(await actions.send("d1")).toBe(false);
    expect(log).toEqual([]);
  });

  it("removes a rejected draft without collapsing its row", async () => {
    const { actions, log } = setup();
    expect(await actions.reject("d1")).toBe(true);
    expect(log).toEqual(["remove-shown d1 collapse=false"]);
  });

  it("removes a sent draft, then clears the cache and reloads because the conversation changed", async () => {
    const { actions, log, ports } = setup();
    const recipients = { to: ["b@example.com"] } as never;
    expect(await actions.send("d1", recipients)).toBe(true);
    expect(ports.sendPending).toHaveBeenCalledWith("d1", recipients);
    expect(log).toEqual(["remove-shown d1 collapse=false", "clear-cache", "reload"]);
  });

  it("reloads again once a queued send settles, so an undone draft returns and a sent one shows", async () => {
    const { actions, log } = setup();
    await actions.send("d1");
    log.length = 0;
    const settle = (draftId: string) => window.dispatchEvent(new CustomEvent(EMAIL_SEND_SETTLED_EVENT, { detail: { send: { id: "s", draftId, state: "cancelled" } } }));
    settle("other");
    expect(log).toEqual([]);
    settle("d1");
    expect(log).toEqual(["clear-cache", "reload"]);
    settle("d1");
    expect(log).toEqual(["clear-cache", "reload"]);
  });

  it("stops listening when the workspace did not send the draft", async () => {
    const { actions, log } = setup({ sendPending: async () => false });
    await actions.send("d1");
    window.dispatchEvent(new CustomEvent(EMAIL_SEND_SETTLED_EVENT, { detail: { send: { id: "s", draftId: "d1", state: "cancelled" } } }));
    expect(log).toEqual([]);
  });
});

describe("a draft saved from the compose window", () => {
  it("merges it into the first message that holds a draft with that id, then closes the window and offers Drafts", () => {
    const { actions, log } = setup({ candidateSources: () => [
      null, undefined, source("m1", [draft("other")]), source("m2", [draft("d1")]), source("m3", [draft("d1")]),
    ] });
    actions.composeSaved(draft("d1"));
    expect(log).toEqual(["merge m2 d1", "close-compose", "notify-saved"]);
  });

  it("still closes the window when no message holds the draft, and merges nothing", () => {
    const { actions, log } = setup({ candidateSources: () => [source("m1", [draft("other")])] });
    actions.composeSaved(draft("d1"));
    expect(log).toEqual(["close-compose", "notify-saved"]);
  });

  it("finds a draft held under a message's single draft field", () => {
    const { actions, log } = setup({ candidateSources: () => [{ id: "m1", draft: draft("d1") }] });
    actions.composeSaved(draft("d1"));
    expect(log[0]).toBe("merge m1 d1");
  });
});
