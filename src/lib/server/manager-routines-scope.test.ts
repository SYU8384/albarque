vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ summary: vi.fn().mockResolvedValue({ id: "report" }), insert: vi.fn(() => ({ select: () => ({ single: async () => ({ data: { id: "run", routine_id: "r", status: "running", started_at: "" } }) }) })) }));
vi.mock("./email-summaries", () => ({ generateEmailSummaryReport: mocks.summary }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: (table: string) => table === "email_labels" ? { select: () => ({ eq: async () => ({ data: [{ id: "hollin", name: "Hollin", status: "active" }] }) }) } : ({ insert: mocks.insert, update: () => { const chain: any = { eq: () => chain, is: () => chain, or: () => chain, select: () => chain, maybeSingle: async () => ({ data: { id: "r" } }), then: (resolve: any) => Promise.resolve({}).then(resolve) }; return chain; } }) }) }));
import { runEmailBriefingRoutine } from "./manager-routines";
import { defaultEmailBriefingSettings, type ManagerRoutine } from "@/lib/manager-routines";
import { interpretBriefingSelection } from "./briefing-selection";
beforeEach(() => vi.clearAllMocks());
describe("routine instruction enforcement", () => {
  it("blocks an unconfirmed custom category instruction before reading mail or starting a model call", async () => {
    const routine: ManagerRoutine = { id: "r", kind: "email_briefing", title: "Briefing", description: "Brief me on email from the Hollin category.", status: "active", settings: defaultEmailBriefingSettings, createdAt: "", updatedAt: "" };
    await expect(runEmailBriefingRoutine("owner", routine)).rejects.toThrow(/confirm.*scope/i);
    expect(mocks.summary).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("passes confirmed category IDs, instructions and the successful-run watermark into generation", async () => {
    const description = "Brief me on email from the Hollin category.";
    const settings = { ...defaultEmailBriefingSettings, selection: { ...interpretBriefingSelection(description, defaultEmailBriefingSettings, [{ id: "hollin", name: "Hollin", status: "active" }]), confirmed: true } };
    const routine: ManagerRoutine = { id: "r", kind: "email_briefing", title: "Briefing", description, status: "active", settings, lastRunAt: "2026-10-12T00:00:00Z", createdAt: "", updatedAt: "" };
    await runEmailBriefingRoutine("owner", routine);
    expect(mocks.summary).toHaveBeenCalledExactlyOnceWith("owner", { origin: "automatic", until: expect.any(String), settings, instructions: description, since: routine.lastRunAt });
  });
});
