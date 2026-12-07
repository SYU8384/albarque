import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  policy: { id: "account", enabled: true, ai_enabled: true, status: "connected", automation_revision: 1 },
  policyReadFails: false, run: vi.fn(), persist: vi.fn(),
}));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: async () => ({ localePreference: "en" }) }));
vi.mock("./agent-usage", () => ({ recordAgentUsageEvent: async () => {} }));
vi.mock("./agent-invocation", () => ({ resolveAgentInvocation: async () => ({ run: state.run }) }));
vi.mock("./email-account-policy", async original => ({
  ...await original<typeof import("./email-account-policy")>(),
  canAutomateEmail: async () => true,
  emailAccountPolicy: async () => { if (state.policyReadFails) throw new Error("Policy unavailable"); return { ...state.policy }; },
}));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from(table: string) {
  const q: any = {};
  for (const name of ["select", "eq", "neq", "gte", "lte", "lt", "in", "order", "limit"]) q[name] = () => q;
  q.insert = (row: unknown) => { state.persist(row); return q; };
  const result = () => ({ error: null, data: table === "email_messages" ? [{ id: "message", sender: "private@example.com", subject: "Private request", text_body: "Private source", triage_queue: "needs_reply", triage_disposition: "active", received_at: "2026-11-04T00:00:00Z" }] : table === "email_summary_reports" ? { id: "report", ...state.persist.mock.calls.at(-1)?.[0] } : [] });
  q.single = async () => result(); q.then = (resolve: any) => Promise.resolve(result()).then(resolve); return q;
} }) }));
import { generateEmailSummaryReport } from "./email-summaries";
beforeEach(() => { state.policy = { id: "account", enabled: true, ai_enabled: true, status: "connected", automation_revision: 1 }; state.policyReadFails = false; state.persist.mockReset(); state.run.mockReset().mockResolvedValue({}); });
it.each(["disabled", "revision", "disconnected", "unreadable"])("does not publish model/fallback content after policy becomes %s", async kind => {
  state.run.mockImplementation(async () => {
    if (kind === "disabled") state.policy.ai_enabled = false;
    if (kind === "revision") state.policy.automation_revision++;
    if (kind === "disconnected") state.policy.status = "disconnected";
    if (kind === "unreadable") state.policyReadFails = true;
    return {};
  });
  await expect(generateEmailSummaryReport("owner", { origin: "automatic" })).rejects.toThrow();
  expect(state.persist).not.toHaveBeenCalled();
});
it("still saves a fallback after model failure when account consent remains current", async () => {
  state.run.mockRejectedValue(new Error("Provider unavailable"));
  await expect(generateEmailSummaryReport("owner", { origin: "automatic" })).resolves.toMatchObject({ id: "report" });
  expect(state.persist).toHaveBeenCalledOnce();
});
