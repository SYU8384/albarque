// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ map: vi.fn(), rpc: vi.fn(), signal: vi.fn(), freshness: vi.fn(), owned: [] as Array<{ id: string }> }));
vi.mock("./email-inbox-projection", async (original) => ({ ...(await original<object>()), mapInboxMessageRows: m.map }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({
  rpc: m.rpc,
  from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: m.owned, error: null }) }) }) }),
}) }));
vi.mock("./email-triage-rules", async (original) => ({ ...(await original<object>()), recordEmailSenderSignal: m.signal }));
vi.mock("./email-triage-settlement", async (original) => ({ ...(await original<object>()), runUserDraftFreshnessSync: m.freshness }));
import { applyBulkEmailMessageAction, applyEmailConversationMute, applyEmailConversationSnooze, applyEmailMessageCommand } from "./email-commands";
import { EmailServiceConflictError, EmailServiceNotFoundError } from "./email-service-types";

const mutedAt = "2026-12-06T09:00:00.000Z";
const db = () => ({ rpc: m.rpc }) as never;
type Row = { id: string; triage_disposition: string; triage_updated_at?: string; user_muted_at?: string | null };
let head: Row;

beforeEach(() => {
  vi.unstubAllEnvs();
  head = { id: "head", triage_disposition: "inbox", triage_updated_at: "2026-12-06T08:00:00.000Z", user_muted_at: null };
  m.map.mockReset().mockImplementation(async (_user: string, rows: Array<{ id: string; user_muted_at?: string | null; triage_disposition?: string }>) =>
    rows.map((row) => ({ id: row.id, mutedAt: row.user_muted_at ?? undefined, disposition: row.triage_disposition })));
  m.signal.mockReset().mockResolvedValue(undefined);
  m.freshness.mockReset().mockResolvedValue(undefined);
  m.rpc.mockReset().mockImplementation(async (name: string, args: { p_muted?: boolean; p_patch?: { disposition?: string } }) => {
    if (name === "om_conversation_head_for_message") return { data: [head], error: null };
    if (name === "om_restore_conversation_status") {
      head = { ...head, triage_disposition: args.p_patch?.disposition ?? head.triage_disposition };
      return { data: head, error: null };
    }
    if (name === "om_set_email_conversation_mute") {
      head = { ...head, user_muted_at: args.p_muted ? mutedAt : null };
      return { data: [head], error: null };
    }
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});

const calls = () => m.rpc.mock.calls.map(([name]) => name);

describe("conversation mute command", () => {
  it("archives an Inbox conversation through the archive path, then mutes every member", async () => {
    await expect(applyEmailConversationMute("u1", "m1", true, db())).resolves.toEqual({
      id: "m1", conversationHeadId: "head", mutedAt, disposition: "archived",
    });
    expect(calls()).toEqual(["om_conversation_head_for_message", "om_conversation_head_for_message", "om_restore_conversation_status", "om_set_email_conversation_mute"]);
    expect(m.rpc).toHaveBeenCalledWith("om_restore_conversation_status", expect.objectContaining({
      p_user: "u1", p_message: "m1", p_expected_head: "head", p_patch: expect.objectContaining({ disposition: "archived" }),
    }));
    expect(m.rpc).toHaveBeenLastCalledWith("om_set_email_conversation_mute", { p_user: "u1", p_message: "m1", p_muted: true });
    expect(m.signal).toHaveBeenCalledWith("u1", "head", "done", expect.anything());
  });

  it("mutes an archived conversation without archiving it again", async () => {
    head.triage_disposition = "archived";
    await applyEmailConversationMute("u1", "head", true, db());
    expect(calls()).toEqual(["om_conversation_head_for_message", "om_set_email_conversation_mute"]);
  });

  it("unmutes without moving the conversation", async () => {
    head = { ...head, triage_disposition: "archived", user_muted_at: mutedAt };
    await expect(applyEmailMessageCommand("u1", "head", { command: "unmute" })).resolves.toEqual({ id: "head", mutedAt: undefined, disposition: "archived" });
    expect(calls()).toEqual(["om_set_email_conversation_mute"]);
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_mute", { p_user: "u1", p_message: "head", p_muted: false });
  });

  it("routes the mute command through the conversation path", async () => {
    head.triage_disposition = "archived";
    await applyEmailMessageCommand("u1", "head", { command: "mute", conversation: true });
    expect(m.rpc).toHaveBeenLastCalledWith("om_set_email_conversation_mute", { p_user: "u1", p_message: "head", p_muted: true });
  });

  it("does not mute when the archive fails", async () => {
    m.rpc.mockImplementation(async (name: string) => name === "om_conversation_head_for_message"
      ? { data: [head], error: null } : { data: null, error: { message: "[conflict] changed" } });
    await expect(applyEmailConversationMute("u1", "m1", true, db())).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(calls()).not.toContain("om_set_email_conversation_mute");
  });

  it.each([
    ["[not_found] message", EmailServiceNotFoundError],
    ["[not_mutable] spam", EmailServiceConflictError],
  ])("maps %s to a typed error", async (message, type) => {
    m.rpc.mockResolvedValue({ data: null, error: { message } });
    await expect(applyEmailConversationMute("u1", "m1", false, db())).rejects.toBeInstanceOf(type);
  });

  it("reports other failures and a missing head", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "database down" } });
    await expect(applyEmailConversationMute("u1", "m1", false, db())).rejects.toThrow("database down");
    m.rpc.mockResolvedValue({ data: [], error: null });
    await expect(applyEmailConversationMute("u1", "m1", false, db())).rejects.toBeInstanceOf(EmailServiceNotFoundError);
  });

  it("refuses to snooze a muted conversation with a clear message", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "[muted] Unmute this conversation before snoozing it." } });
    const snooze = applyEmailConversationSnooze("u1", "m1", "2026-12-07T09:00:00.000Z", db());
    await expect(snooze).rejects.toBeInstanceOf(EmailServiceConflictError);
    await expect(applyEmailConversationSnooze("u1", "m1", "2026-12-07T09:00:00.000Z", db())).rejects.toThrow("Unmute this conversation before snoozing it.");
  });
});

describe("bulk mute", () => {
  it("mutes each selected conversation and reports the ones that fail", async () => {
    head.triage_disposition = "archived";
    m.owned = [{ id: "a" }, { id: "b" }];
    m.rpc.mockImplementation(async (name: string, args: { p_message?: string; p_muted?: boolean }) => {
      if (name === "om_conversation_head_for_message") return { data: [head], error: null };
      if (name === "om_set_email_conversation_mute") return args.p_message === "b"
        ? { data: null, error: { message: "[not_mutable] spam" } }
        : { data: [{ ...head, id: args.p_message, user_muted_at: mutedAt }], error: null };
      return { data: null, error: { message: `unexpected ${name}` } };
    });
    await expect(applyBulkEmailMessageAction("u1", { action: "mute", messageIds: ["a", "b", "missing"] })).resolves.toEqual({
      updatedCount: 1, updated: ["a"], skipped: ["missing"],
      errors: [{ messageId: "b", error: "Only Inbox and archived conversations can be muted." }],
    });
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_mute", { p_user: "u1", p_message: "a", p_muted: true });
  });

  it("unmutes each selected conversation", async () => {
    m.owned = [{ id: "a" }];
    await expect(applyBulkEmailMessageAction("u1", { action: "unmute", messageIds: ["a"] })).resolves.toMatchObject({ updated: ["a"], errors: [] });
    expect(calls()).toEqual(["om_set_email_conversation_mute"]);
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_mute", { p_user: "u1", p_message: "a", p_muted: false });
  });
});
