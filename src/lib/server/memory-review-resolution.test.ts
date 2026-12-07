import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { previewMemoryResolution, resolveMemoryReview, signMemoryPreview, readMemoryPreview } from "./memory-review-resolution";
const run = vi.hoisted(() => vi.fn());
vi.mock("./agent-invocation", () => ({ runAgentWorkflow: run }));
vi.mock("./email-config", () => ({ requireSupabaseEnv: () => ({ serviceRoleKey: "test-only-preview-key" }) }));
function database() {
  const row = { id: "review", user_id: "u", revision: 3, status: "suggested", topic_title: "GSPS or SPSE?", body_md: "Claim A GSPS, claim B SPSE. Please confirm.", reconciliation: { kind: "conflict", sources: [{ entryId: "source", evidenceQuote: "Program unit" }], targets: [], reason: "Conflicting unit" } };
  const original = { id: "source", user_id: "u", revision: 2, status: "archived", body_md: "Original evidence" };
  const rpc = vi.fn(async () => ({ data: { status: "active" }, error: null }));
  const from = () => {
    let owner = "", id = "";
    const chain = { select: () => chain, eq: (field: string, value: string) => { if (field === "id") id = value; if (field === "user_id") owner = value; return chain; }, maybeSingle: async () => ({ data: owner !== "u" ? null : id === "review" ? row : original, error: null }) };
    return chain;
  };
  return { db: { from, rpc } as unknown as SupabaseClient, row, original, rpc };
}
beforeEach(() => run.mockReset().mockResolvedValue({ reply: "", proposedMutations: [], memoryTopicMutations: [{ kind: "create", title: "Doctoral program", bodyMd: "The doctoral program is GSPS." }] }));
describe("review-scoped memory answers", () => {
  it("previews without writes and saves only after an explicit signed preview", async () => {
    const { db, rpc } = database(); const result = await previewMemoryResolution("u", "review", 3, "My program is GSPS.", db);
    expect(result.preview?.bodyMd).toContain("GSPS"); expect(rpc).not.toHaveBeenCalled(); expect(run.mock.calls[0][2].disableTools).toBe(true);
    await resolveMemoryReview("u", "review", 3, result.preview!.token, "Hollin doctoral program", "My doctoral program is GSPS, urban studies.", db);
    expect(rpc).toHaveBeenCalledWith("om_resolve_memory_review", expect.objectContaining({ p_answer: "My program is GSPS.", p_title: "Hollin doctoral program", p_body: "My doctoral program is GSPS, urban studies.", p_sources: [{ kind: "memory", id: "source", version: "2" }] }));
  });
  it("returns a focused question when the answer is insufficient", async () => {
    const { db, rpc } = database(); run.mockResolvedValueOnce({ reply: "Which unit awarded your doctoral enrollment?", memoryTopicMutations: [] });
    expect(await previewMemoryResolution("u", "review", 3, "I work with both.", db)).toMatchObject({ preview: null, question: "Which unit awarded your doctoral enrollment?" }); expect(rpc).not.toHaveBeenCalled();
  });
  it("rejects foreign owners, stale revisions and stale source snapshots", async () => {
    const { db, original, rpc } = database(); await expect(previewMemoryResolution("foreign", "review", 3, "GSPS", db)).rejects.toThrow("MEMORY_NOT_FOUND");
    await expect(previewMemoryResolution("u", "review", 2, "GSPS", db)).rejects.toThrow("MEMORY_STALE_REVIEW");
    const result = await previewMemoryResolution("u", "review", 3, "GSPS", db); original.revision++;
    await expect(resolveMemoryReview("u", "review", 3, result.preview!.token, "Program", "Program is GSPS.", db)).rejects.toThrow("MEMORY_STALE_REVIEW"); expect(rpc).not.toHaveBeenCalled();
  });
  it("detects sources changed during inference and keeps memory unchanged on provider failures", async () => {
    const { db, original, rpc } = database(); run.mockImplementationOnce(async () => { original.revision++; return { memoryTopicMutations: [{ kind: "create", title: "Program", bodyMd: "GSPS program" }] }; });
    await expect(previewMemoryResolution("u", "review", 3, "GSPS", db)).rejects.toThrow("MEMORY_STALE_REVIEW");
    run.mockResolvedValueOnce({ setupRequired: true }); await expect(previewMemoryResolution("u", "review", 3, "GSPS", db)).rejects.toThrow("unavailable"); expect(rpc).not.toHaveBeenCalled();
  });
  it("rejects modified, expired and cross-owner receipts", async () => {
    const { db } = database(); const result = await previewMemoryResolution("u", "review", 3, "GSPS", db);
    expect(() => readMemoryPreview(result.preview!.token + "x")).toThrow("MEMORY_INVALID_PREVIEW");
    const receipt = readMemoryPreview(result.preview!.token); expect(() => readMemoryPreview(signMemoryPreview({ ...receipt, expires: 1 }))).toThrow("MEMORY_STALE_REVIEW");
    await expect(resolveMemoryReview("foreign", "review", 3, result.preview!.token, "Program", "GSPS", db)).rejects.toThrow("MEMORY_INVALID_PREVIEW");
  });
  it("rejects duplicate resolution after the review has changed", async () => {
    const { db, row, rpc } = database(); const result = await previewMemoryResolution("u", "review", 3, "GSPS", db);
    row.status = "archived"; row.revision++;
    await expect(resolveMemoryReview("u", "review", 3, result.preview!.token, "Program", "GSPS", db)).rejects.toThrow("MEMORY_STALE_REVIEW"); expect(rpc).not.toHaveBeenCalled();
  });
});
