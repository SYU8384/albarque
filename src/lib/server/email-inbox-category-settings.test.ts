import { beforeEach, expect, it, vi } from "vitest";
import { listInboxCategorySettings } from "./email-triage-label-store";

const mocks = vi.hoisted(() => {
  const result = { data: [] as Record<string, unknown>[], error: null as { message: string } | null };
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn(async () => result),
  };
  return { result, query, from: vi.fn(() => query) };
});
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));

beforeEach(() => { vi.clearAllMocks(); mocks.result.data = []; mocks.result.error = null; });

it("loads startup visibility in one tenant-scoped read even for categories with policies", async () => {
  mocks.result.data = [{ id: "label", slug: "private", name: "Private", kind: "custom", status: "active", show_in_unfiltered_inbox: false, is_hidden: false, active_policy_version_id: "policy" }];
  const labels = await listInboxCategorySettings("owner");
  expect(mocks.from.mock.calls).toEqual([["email_labels"]]);
  expect(mocks.query.eq.mock.calls).toEqual([["user_id", "owner"], ["status", "active"]]);
  expect(mocks.query.order).toHaveBeenCalledOnce();
  expect(labels).toMatchObject([{ id: "label", showInUnfilteredInbox: false, activePolicyVersionId: "policy", isHidden: false }]);
});

it("propagates settings failures instead of silently changing exclusions", async () => {
  mocks.result.error = { message: "settings unavailable" };
  await expect(listInboxCategorySettings("owner")).rejects.toThrow("settings unavailable");
});