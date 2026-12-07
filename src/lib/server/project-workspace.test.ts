import { expect, it, vi } from "vitest";
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));
import { parseProjectWorkspaceChange, readOverviewContext } from "./project-workspace";
const revision = "2026-11-08T00:00:00Z", id = "10000000-0000-4000-8000-000000000001";
it("requires valid owner-facing revisions and bounded objective content", () => {
 expect(parseProjectWorkspaceChange({ action: "create", expectedUpdatedAt: revision, title: "Submit paper", details: "", dueAt: null }).change.action).toBe("create");
 for (const change of [{ title: "" }, { title: "x".repeat(161) }, { dueAt: "next week" }, { details: "x".repeat(2001) }]) expect(() => parseProjectWorkspaceChange({ action: "create", expectedUpdatedAt: revision, title: "Paper", details: "", dueAt: null, ...change })).toThrow();
 expect(() => parseProjectWorkspaceChange({ action: "done", id, expectedUpdatedAt: revision })).toThrow();
 expect(parseProjectWorkspaceChange({ action: "done", id, expectedUpdatedAt: revision, expectedObjectiveUpdatedAt: revision }).change.id).toBe(id);
});
it("accepts an explicit recent-mail draft and normalizes the review timestamp on save", () => {
 const draft = parseProjectWorkspaceChange({ action: "draft", expectedUpdatedAt: revision, reviewRecentMail: true });
 expect(draft.change).toEqual({ action: "draft", reviewRecentMail: true });
 const overview = parseProjectWorkspaceChange({ action: "overview", expectedUpdatedAt: revision, description: "Paper", manualStatus: true,
   context: { state: "needs_review", status: "Revisions attached", nextStep: null, reviewedMailThrough: revision } });
 expect(overview.change).toMatchObject({ context: { reviewedMailThrough: "2026-11-08T00:00:00.000Z" } });
});
it("rejects malformed context and strips client-supplied automatic publication fields", () => {
 expect(readOverviewContext({ state: "complete", status: "All done", nextStep: null })).toBeNull();
 const parsed = parseProjectWorkspaceChange({ action: "refresh", expectedUpdatedAt: revision, context: { state: "no_open_step", status: "Forged", nextStep: null }, manualStatus: false });
 expect(parsed.change).not.toHaveProperty("context");
 expect(() => parseProjectWorkspaceChange({ action: "overview", expectedUpdatedAt: revision, description: "Paper", context: { state: "needs_review", status: "", nextStep: null } })).toThrow();
});