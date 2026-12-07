import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const state = vi.hoisted(() => ({ load: vi.fn(), request: vi.fn(), updates: [] as Record<string, unknown>[], filters: [] as [string, unknown][] }));
vi.mock("@/lib/server/email-recent-triage", async original => ({ ...(await original<typeof import("@/lib/server/email-recent-triage")>()), requestRecentMailTriage: state.request }));
vi.mock("@/lib/server/route-envelope", () => ({ withRouteAuth: (handler: Function) => (request: NextRequest, context: unknown) => handler({ id: "owner" }, request, context) }));
vi.mock("@/lib/server/mail-accounts", async original => ({ ...(await original<typeof import("@/lib/server/mail-accounts")>()), loadMailAccount: state.load, requireMailAccounts: vi.fn() }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => {
  const query = { update: (values: Record<string, unknown>) => { state.updates.push(values); return query; }, eq: (key: string, value: unknown) => { state.filters.push([key,value]); return query; }, or: () => query, select: async () => ({ data: [{ id: "account-1" }], error: null }) };
  return query;
} }) }));
import { PATCH } from "./route";
function patch(body: unknown) { return PATCH(new NextRequest("https://app.albarque.com/api/email/accounts/account-1", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ accountId: "account-1" }) }); }
describe("owner-scoped account controls", () => {
  beforeEach(() => { vi.clearAllMocks(); state.updates.length=0; state.filters.length=0; state.load.mockResolvedValue({ id: "account-1", status: "connected", enabled: true, generation: 4, lease_until: null }); });
  it("updates switches without changing credentials or authentication status", async () => {
    await patch({ enabled: false, aiEnabled: false, learningSourceEnabled: true });
    expect(state.load).toHaveBeenCalledWith("owner", "account-1");
    expect(state.updates[0]).toMatchObject({ enabled: false, ai_enabled: false, learning_source_enabled: true, generation: 5 });
    expect(state.updates[0]).not.toHaveProperty("encrypted_credentials");
    expect(state.updates[0]).not.toHaveProperty("status");
    expect(state.filters).toContainEqual(["user_id", "owner"]);
    expect(state.filters).toContainEqual(["generation", 4]);
  });
  it("resets overrides to inheritance without touching shared settings", async () => {
    await patch({ draftingOverrides: null });
    expect(state.updates[0]).toHaveProperty("drafting_overrides", null);
  });
  it("merges a signature update without replacing the account's other preferences", async () => {
    state.load.mockResolvedValue({ id: "account-1", status: "connected", generation: 4, draftingOverrides: { tone: "formal", fontFamily: "georgia" } });
    await patch({ draftingOverrides: { signatureName: "Work signature" } });
    expect(state.updates[0].drafting_overrides).toEqual({ tone: "formal", fontFamily: "georgia", signatureName: "Work signature" });
  });
  it("refuses to enable disconnected accounts", async () => {
    state.load.mockResolvedValue({ status: "disconnected", generation: 4 });
    await expect(patch({ enabled: true })).rejects.toMatchObject({ status: 409 });
    expect(state.updates).toHaveLength(0);
  });
  it("does not race an active provider lease", async () => {
    state.load.mockResolvedValue({ status: "connected", generation: 4, lease_until: new Date(Date.now()+60000).toISOString() });
    await expect(patch({ enabled: false })).rejects.toMatchObject({ status: 409 });
    expect(state.updates).toHaveLength(0);
  });
  it.each([{ aiEnabled: "false" }, { draftingOverrides: { encrypted_credentials: "invalid" } }])("rejects invalid control payloads", async body => {
    await expect(patch(body)).rejects.toMatchObject({ status: 400 });
    expect(state.updates).toHaveLength(0);
  });
  it("requests recent-mail sorting after turning Automatic AI on", async () => {
    state.request.mockResolvedValue("accepted");
    const response = await patch({ aiEnabled: true, recentTriageDays: 7 });
    expect(state.updates[0]).toMatchObject({ ai_enabled: true });
    expect(state.updates[0]).not.toHaveProperty("recentTriageDays");
    expect(state.request).toHaveBeenCalledWith("owner", "account-1", 7);
    expect(await response.json()).toEqual({ ok: true, recentTriage: "accepted" });
  });
  it("turns Automatic AI on without sorting older mail when the owner declines", async () => {
    const response = await patch({ aiEnabled: true, recentTriageDays: 0 });
    expect(state.updates[0]).toMatchObject({ ai_enabled: true });
    expect(state.request).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ ok: true });
  });
  it("keeps the setting change when the sorting request is unavailable", async () => {
    state.request.mockRejectedValue(new Error("rpc down"));
    const response = await patch({ aiEnabled: true, recentTriageDays: 3 });
    expect(state.updates).toHaveLength(1);
    expect(await response.json()).toEqual({ ok: true, recentTriage: "unavailable" });
  });
  it.each([{ aiEnabled: true, recentTriageDays: 30 }, { aiEnabled: false, recentTriageDays: 7 }, { recentTriageDays: 7 }])("rejects a recent-mail window that is not part of turning AI on: %j", async body => {
    await expect(patch(body)).rejects.toMatchObject({ status: 400 });
    expect(state.updates).toHaveLength(0);
    expect(state.request).not.toHaveBeenCalled();
  });
});
