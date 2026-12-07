import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ inserted: undefined as Record<string, unknown> | undefined }));
vi.mock("./email-connectors", () => ({ findRouteByKey: async () => ({ user_id: "owner", route_key: "route", verification_token: null }), getFirstConfiguredConnector: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: (table: string) => {
  const chain = {
    select: () => chain, eq: () => chain, gt: () => chain,
    maybeSingle: async () => ({ data: table === "email_accounts" ? { id: "account" } : null, error: null }),
    insert: (payload: Record<string, unknown>) => { state.inserted = payload; return chain; },
    single: async () => ({ data: null, error: { code: "FIXTURE_STOP", message: "Fixture stops after recording the insert payload." } }),
  }; return chain;
} }) }));
import { routeInboundEmail } from "./email-inbound-routing";
beforeEach(() => { state.inserted = undefined; vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());
it("routes an emoji-boundary email to valid persistence JSON without truncating its source body", async () => {
  const text = "a".repeat(358) + "😀" + "remaining original email";
  await expect(routeInboundEmail({ routeKey: "route", resendEmailId: "receipt", from: "sender@example.com", to: ["owner@example.com"], cc: [], bcc: [], subject: "Fixture", text, messageId: "<fixture@example.com>", references: [], receivedAt: "2026-11-08T14:00:00Z", attachments: [], direction: "incoming" }, { account: { id: "account", userId: "owner", provider: "gmail", generation: 1, leaseId: "lease" } })).rejects.toThrow("Fixture stops");
  expect(state.inserted?.text_body).toBe(text);
  expect(state.inserted?.account_id).toBe("account");
  expect(String(state.inserted?.card_preview).isWellFormed()).toBe(true);
  expect(String(state.inserted?.card_preview)).toBe("a".repeat(358) + "…");
  expect(console.warn).toHaveBeenCalledWith("[mail-import] repaired unicode", expect.objectContaining({ previewBoundaryAdjusted: true, sourceBodyRepaired: false }));
});
