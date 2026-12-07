import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import { emailEligibleToday } from "@/lib/email-attention";
import type { InboxMessageListItem } from "@/lib/types";
import { canToggleInboxMute, inboxMuteArchives, inboxMuteCommandFor, runInboxMuteCommand, undoInboxMute } from "./inbox-mute";
import { InboxMessageListRow } from "./message-list-row";

const now = new Date("2026-12-06T12:00:00Z");
function message(patch: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return {
    id: "noisy", fromEmail: "list@example.com", sender: "List <list@example.com>", recipients: ["owner@example.com"],
    subject: "Noisy thread", preview: "Another reply", attachments: [], receivedAt: now.toISOString(),
    workflowState: "suggestions", replyState: "none", workState: "none", recommendedAction: "reply", urgencyReasons: [],
    managerSentence: "", linkedRecordCount: 0, cardPreview: "", cardContentFlags: [], verificationMatched: false,
    triage: { queue: "needs_reply", priority: "high", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
    ...patch,
  };
}
const archived = (patch: Partial<InboxMessageListItem> = {}) => message({ ...patch, triage: { ...message().triage, disposition: "archived" } });
const spam = () => message({ triage: { ...message().triage, disposition: "spam" } });

describe("the mute command", () => {
  it("toggles: Mute for an unmuted conversation, Unmute for a muted one", () => {
    expect(inboxMuteCommandFor(message())).toBe("mute");
    expect(inboxMuteCommandFor(archived({ mutedAt: "2026-12-05T00:00:00Z" }))).toBe("unmute");
  });

  it("applies to Inbox and archived conversations, and a muted one can always be unmuted", () => {
    expect(canToggleInboxMute(message())).toBe(true);
    expect(canToggleInboxMute(archived())).toBe(true);
    expect(canToggleInboxMute(spam())).toBe(false);
    expect(canToggleInboxMute({ ...spam(), mutedAt: "2026-12-05T00:00:00Z" })).toBe(true);
  });

  it("archives only when muting an Inbox conversation", () => {
    expect(inboxMuteArchives(message(), "mute")).toBe(true);
    expect(inboxMuteArchives(archived(), "mute")).toBe(false);
    expect(inboxMuteArchives(message(), "unmute")).toBe(false);
  });

  it("sends the toggle through the product API and returns the updated message", async () => {
    const updated = archived({ mutedAt: "2026-12-06T12:00:00Z" });
    const send = vi.fn().mockResolvedValue({ message: updated });
    await expect(runInboxMuteCommand(send, message())).resolves.toBe(updated);
    expect(send).toHaveBeenCalledWith("noisy", "mute", undefined, "Could not mute this conversation.");
    await runInboxMuteCommand(send, updated);
    expect(send).toHaveBeenLastCalledWith("noisy", "unmute", undefined, "Could not unmute this conversation.");
  });

  it("reports a failed command", async () => {
    await expect(runInboxMuteCommand(vi.fn().mockResolvedValue({ error: "Only Inbox and archived conversations can be muted." }), spam(), "mute"))
      .rejects.toThrow("Only Inbox and archived conversations can be muted.");
    await expect(runInboxMuteCommand(vi.fn().mockResolvedValue({}), message())).rejects.toThrow("Could not mute this conversation.");
  });
});

describe("Undo for Mute", () => {
  const before = message().triage!;
  it("unmutes and puts a conversation that muting archived back in its Inbox status", async () => {
    const calls: string[] = [];
    const unmute = vi.fn(async () => { calls.push("unmute"); return { id: "noisy", updatedAt: "v2", conversationHeadId: "head" }; });
    const restore = vi.fn(async () => { calls.push("restore"); });
    await undoInboxMute({ before, archived: true, unmute, restore });
    expect(calls).toEqual(["unmute", "restore"]);
    expect(restore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      queue: "needs_reply", disposition: "inbox", priority: "high", dueAt: null,
      expectedUpdatedAt: "v2", expectedConversationHeadId: "head",
    }));
  });

  it("only unmutes a conversation that muting did not archive", async () => {
    const restore = vi.fn();
    await undoInboxMute({ before: archived().triage!, archived: false, unmute: async () => ({ id: "noisy", updatedAt: "v2" }), restore });
    expect(restore).not.toHaveBeenCalled();
  });

  it("does not restore when unmuting fails, so a stale status never overwrites a newer one", async () => {
    const restore = vi.fn();
    await expect(undoInboxMute({ before, archived: true, unmute: async () => { throw new Error("conflict"); }, restore })).rejects.toThrow("conflict");
    expect(restore).not.toHaveBeenCalled();
  });
});

describe("muted conversations in lists and Today", () => {
  const rowProps = { checked: false, selected: false, pinBusy: false, showReceivingAccount: false, onMarkerCommand: vi.fn(), onLongPress: vi.fn(), onSelect: vi.fn() };

  it("shows a Muted chip in search and Archive rows", () => {
    render(<InboxMessageListRow {...rowProps} message={archived({ mutedAt: "2026-12-05T00:00:00Z" })} mutedChip="Muted" />);
    expect(screen.getByText("Muted")).toHaveClass("om-muted-chip");
    expect(screen.getByRole("option").getAttribute("aria-label")).toContain("Muted");
  });

  it("shows no chip for a conversation that is not muted", () => {
    render(<InboxMessageListRow {...rowProps} message={archived()} mutedChip="Muted" />);
    expect(screen.queryByText("Muted")).not.toBeInTheDocument();
  });

  it("keeps a muted conversation off Today even if it is back in Inbox", () => {
    const state = { done: {}, dismissed: {}, pinned: {} };
    expect(emailEligibleToday(message(), now, state)).toBe(true);
    expect(emailEligibleToday(message({ mutedAt: "2026-12-05T00:00:00Z" }), now, state)).toBe(false);
  });

  it("has every mute string in each supported language", () => {
    expect(Object.keys(ja.mute).sort()).toEqual(Object.keys(en.mute).sort());
    expect(Object.keys(zh.mute).sort()).toEqual(Object.keys(en.mute).sort());
    expect(en.mute).toMatchObject({ mute: "Mute", unmute: "Unmute", chip: "Muted" });
  });
});
