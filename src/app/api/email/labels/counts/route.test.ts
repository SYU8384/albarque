// @vitest-environment node
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ full: vi.fn(), settings: vi.fn(), counts: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: async () => ({ id: "owner" }), authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/email-triage-label-store", () => ({ listEmailLabels: m.full, listInboxCategorySettings: m.settings }));
vi.mock("@/lib/server/email-category-counts", () => ({ getEmailLabelCounts: m.counts, emptyEmailLabelCounts: () => ({ inbox: 0, unread: 0 }) }));
import { GET } from "./route";
it("uses read-only settings for category badges without loading policy versions or initializing labels", async () => {
  const labels = [{ id: "visible", isHidden: false, showInUnfilteredInbox: false }, { id: "hidden", isHidden: true }];
  m.full.mockResolvedValue(labels); m.settings.mockResolvedValue(labels); m.counts.mockResolvedValue(new Map([["visible", { inbox: 3, unread: 1 }]]));
  const response = await GET(new NextRequest("http://localhost/api/email/labels/counts"));
  expect(m.full).not.toHaveBeenCalled();
  expect(m.settings).toHaveBeenCalledWith("owner");
  expect(m.counts).toHaveBeenCalledWith("owner", [labels[0]]);
  expect(await response.json()).toEqual({ labels: [{ ...labels[0], counts: { inbox: 3, unread: 1 } }] });
});
