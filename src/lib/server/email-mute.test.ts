// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ rpc: vi.fn(), row: vi.fn(), mirror: vi.fn() }));
vi.mock("./email-commands", () => ({ mirrorEmailMessageCommandToGmail: m.mirror }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => { throw new Error("use the injected client"); } }));
import { routeMutedConversationArrival } from "./email-mute";

const stored = { id: "m3", user_id: "u1", account_id: "a1", triage_disposition: "archived", user_muted_at: "2026-12-06T09:00:00.000Z" };
function db() {
  const chain: Record<string, unknown> = {};
  Object.assign(chain, { select: () => chain, eq: () => chain, maybeSingle: m.row });
  return { rpc: m.rpc, from: () => chain } as never;
}

beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: "muted", error: null });
  m.row.mockReset().mockResolvedValue({ data: stored, error: null });
  m.mirror.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("mute on arrival", () => {
  it("stores new mail in a muted conversation archived and mirrors the archive", async () => {
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("muted");
    expect(m.rpc).toHaveBeenCalledWith("om_route_email_mute_on_arrival", { p_user: "u1", p_message: "m3" });
    // The mirror decides itself whether mailbox actions are on, like any archive.
    expect(m.mirror).toHaveBeenCalledWith("u1", stored, "archive");
  });

  it("routes as usual when being newly added to To unmuted the conversation", async () => {
    m.rpc.mockResolvedValue({ data: "unmuted", error: null });
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("unmuted");
    expect(m.mirror).not.toHaveBeenCalled();
  });

  it("leaves mail in conversations that are not muted alone", async () => {
    m.rpc.mockResolvedValue({ data: "none", error: null });
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("none");
    expect(m.mirror).not.toHaveBeenCalled();
  });

  it("never checks outgoing mail", async () => {
    await expect(routeMutedConversationArrival("u1", { id: "m4", direction: "outgoing" }, db())).resolves.toBe("none");
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("routes as usual when the check fails, so mute never loses mail", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "function om_route_email_mute_on_arrival does not exist" } });
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("none");
    m.rpc.mockRejectedValue(new Error("network"));
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("none");
    expect(m.mirror).not.toHaveBeenCalled();
  });

  it("keeps the message archived here when the provider archive fails", async () => {
    m.mirror.mockRejectedValue(new Error("Gmail unavailable"));
    await expect(routeMutedConversationArrival("u1", { id: "m3", direction: "incoming" }, db())).resolves.toBe("muted");
    expect(console.error).toHaveBeenCalledWith("[email-mute] provider archive failed:", "Gmail unavailable");
  });
});
