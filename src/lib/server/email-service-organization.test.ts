import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
const freshness = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({ ensureLabels: vi.fn(), hydrateLabels: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
vi.mock("./email-triage-label-store", () => ({
  ensureDefaultEmailLabels: store.ensureLabels,
  hydrateEmailLabelsForMessages: store.hydrateLabels,
}));
vi.mock("./email-draft-freshness", () => ({ syncDraftFreshnessAfterTriage: freshness }));
vi.mock("./email-inbox-projection", () => ({
  mapInboxMessageRows: async (_user: string, rows: { id: string }[]) => rows,
  mapEmailMessageRow: (row: { id: string }) => row,
}));

import { applyEmailMessageCommand, updateEmailMessageTriage } from "./email-commands";

const version = "2026-11-05T00:00:00Z";
const olderId = "older-email";
const headId = "latest-email";
const user = "owner";
const head = { id: headId, user_id: user, triage_queue: "needs_reply", triage_disposition: "archived", triage_updated_at: version };

describe("organizing an older email in a conversation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    store.hydrateLabels.mockResolvedValue(new Map());
  });

  it("restores the conversation directly to the chosen status in one guarded update", async () => {
    db.rpc.mockResolvedValueOnce({ data: [head] }).mockResolvedValueOnce({ data: head });
    const result = await applyEmailMessageCommand(user, olderId, {
      command: "mark_suggestions", conversation: true, expectedConversationHeadId: headId, expectedUpdatedAt: version,
    });

    expect(db.rpc.mock.calls).toEqual([
      ["om_conversation_head_for_message", { p_user: user, p_message: olderId }],
      ["om_restore_conversation_status", {
        p_user: user, p_message: olderId, p_expected_head: headId, p_expected_updated: version,
        p_patch: expect.objectContaining({ queue: "needs_reply", disposition: "inbox" }),
      }],
    ]);
    expect(result).toMatchObject({ id: olderId, conversationHeadId: headId });
    expect(freshness).toHaveBeenCalledWith(user, headId, db);
    expect(db.from).not.toHaveBeenCalled();
    expect(store.ensureLabels).not.toHaveBeenCalled();
  });

  it("applies a category to the selected email through the message mutation only", async () => {
    db.rpc.mockResolvedValue({ data: { id: olderId } });
    const result = await updateEmailMessageTriage(user, olderId, { addLabelIds: ["custom-category"] });

    expect(db.rpc.mock.calls).toEqual([["om_apply_email_triage_update", {
      p_user_id: user, p_message_id: olderId, p_actor: "user", p_patch: { addLabelIds: ["custom-category"] },
    }]]);
    expect(store.hydrateLabels).toHaveBeenCalledWith(user, [olderId], db);
    expect(result.id).toBe(olderId);
    expect(freshness).not.toHaveBeenCalled();
    expect(store.ensureLabels).not.toHaveBeenCalled();
  });

  it("rejects a newly arrived head before mutating the conversation", async () => {
    db.rpc.mockResolvedValue({ data: [{ ...head, id: "newer-email" }] });
    await expect(applyEmailMessageCommand(user, olderId, {
      command: "mark_fyi", conversation: true, expectedConversationHeadId: headId, expectedUpdatedAt: version,
    })).rejects.toThrow("Conversation changed");
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });

  it("uses the same FYI transition for the dialog and Inbox Move", async () => {
    db.rpc.mockResolvedValueOnce({ data: [head] }).mockResolvedValueOnce({ data: head });
    await applyEmailMessageCommand(user, olderId, { command: "mark_fyi", conversation: true });
    expect(db.rpc).toHaveBeenLastCalledWith("om_restore_conversation_status", expect.objectContaining({
      p_patch: expect.objectContaining({ queue: "fyi", disposition: "inbox", priority: "low", flags: [], dueAt: null }),
    }));
  });
});
