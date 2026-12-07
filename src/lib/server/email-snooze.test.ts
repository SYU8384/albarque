// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ map: vi.fn(), rpc: vi.fn() }));
vi.mock("./email-inbox-projection", async (original) => ({ ...(await original<object>()), mapInboxMessageRows: m.map }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: m.rpc }) }));
import { applyEmailConversationSnooze, applyEmailMessageCommand } from "./email-commands";
import { EmailServiceConflictError, EmailServiceNotFoundError } from "./email-service-types";

const until = "2026-12-06T09:00:00.000Z";
const db = () => ({ rpc: m.rpc }) as never;
beforeEach(() => {
  m.map.mockReset().mockImplementation(async (_user: string, rows: Array<{ id: string; user_snoozed_until: string | null }>) =>
    rows.map((row) => ({ id: row.id, snoozedUntil: row.user_snoozed_until ?? undefined })));
  m.rpc.mockReset().mockResolvedValue({ data: [{ id: "m1", user_snoozed_until: until }], error: null });
});

describe("conversation snooze command", () => {
  it("snoozes the conversation through the owner-scoped RPC and returns the head", async () => {
    await expect(applyEmailConversationSnooze("u1", "m1", until, db())).resolves.toEqual({ id: "m1", snoozedUntil: until });
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_snooze", { p_user: "u1", p_message: "m1", p_until: until });
  });
  it("maps a head that differs from the selected message back to that message", async () => {
    m.rpc.mockResolvedValue({ data: [{ id: "head", user_snoozed_until: until }], error: null });
    await expect(applyEmailConversationSnooze("u1", "m1", until, db())).resolves.toEqual({ id: "m1", conversationHeadId: "head", snoozedUntil: until });
  });
  it("unsnoozes with a null time", async () => {
    m.rpc.mockResolvedValue({ data: [{ id: "m1", user_snoozed_until: null }], error: null });
    await applyEmailMessageCommand("u1", "m1", { command: "unsnooze" });
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_snooze", { p_user: "u1", p_message: "m1", p_until: null });
  });
  it("routes the snooze command with its time", async () => {
    await applyEmailMessageCommand("u1", "m1", { command: "snooze", until });
    expect(m.rpc).toHaveBeenCalledWith("om_set_email_conversation_snooze", { p_user: "u1", p_message: "m1", p_until: until });
  });
  it.each([
    ["[not_found] message", EmailServiceNotFoundError],
    ["[pinned] conversation", EmailServiceConflictError],
    ["[not_inbox] conversation", EmailServiceConflictError],
    ["[invalid_snooze] time", EmailServiceConflictError],
  ])("maps %s to a typed error", async (message, type) => {
    m.rpc.mockResolvedValue({ data: null, error: { message } });
    await expect(applyEmailConversationSnooze("u1", "m1", until, db())).rejects.toBeInstanceOf(type);
  });
  it("reports other failures and a missing head", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "database down" } });
    await expect(applyEmailConversationSnooze("u1", "m1", until, db())).rejects.toThrow("database down");
    m.rpc.mockResolvedValue({ data: [], error: null });
    await expect(applyEmailConversationSnooze("u1", "m1", until, db())).rejects.toBeInstanceOf(EmailServiceNotFoundError);
  });
});
