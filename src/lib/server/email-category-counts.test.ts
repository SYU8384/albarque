import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEmailLabelCounts } from "./email-category-counts";
import type { EmailLabelSummary } from "@/lib/types";

const mockRpc = vi.fn();

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    rpc: mockRpc
  })
}));

describe("getEmailLabelCounts", () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  it("returns an empty map for an empty label list", async () => {
    const counts = await getEmailLabelCounts("user-1", []);
    expect(counts.size).toBe(0);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("maps RPC rows to EmailLabelCounts", async () => {
    mockRpc.mockResolvedValue({
      data: [
        { label_id: "label-1", inbox: 5, unread: 2, actionable_unread: 7, done: 1, suggested: 3, suggestions: 4, important: 6, waiting: 1, fyi: 2, spam: 0, trash: 1, unread_suggestions: 1, unread_important: 1, unread_waiting: 0, unread_fyi: 0, unread_done: 0, unread_spam: 0, unread_trash: 0 },
        { label_id: "label-2", inbox: 0, unread: 0, actionable_unread: 0, done: 0, suggested: 0, unread_suggestions: 0, unread_important: 0, unread_waiting: 0, unread_fyi: 0, unread_done: 0, unread_spam: 0, unread_trash: 0 }
      ],
      error: null
    });

    const labels: EmailLabelSummary[] = [
      {
        id: "label-1",
        slug: "clients",
        name: "Clients",
        kind: "custom",
        description: "",
        routingInstructions: "",
        counterexamples: "",
        applicationMode: "auto",
        status: "active",
        createdBy: "user",
        isPinned: true,
        isHidden: false,
        showInUnfilteredInbox: true
      },
      {
        id: "label-2",
        slug: "press",
        name: "Press",
        kind: "custom",
        description: "",
        routingInstructions: "",
        counterexamples: "",
        applicationMode: "suggest",
        status: "active",
        createdBy: "user",
        isPinned: false,
        isHidden: false,
        showInUnfilteredInbox: true
      }
    ];

    const counts = await getEmailLabelCounts("user-1", labels);

    expect(mockRpc).toHaveBeenCalledWith("om_email_label_counts", {
      p_user_id: "user-1",
      p_label_ids: ["label-1", "label-2"]
    });
    expect(counts.get("label-1")).toEqual({
      inbox: 5,
      unread: 2,
      unreadViews: {
        suggestions: 1,
        important: 1,
        waiting: 0,
        fyi: 0,
        done: 0,
        spam: 0,
        trash: 0
      },
      actionableUnread: 7,
      done: 1,
      suggested: 3,
      views: {
        suggestions: 4,
        important: 6,
        waiting: 1,
        fyi: 2,
        done: 1,
        spam: 0,
        trash: 1
      }
    });
    expect(counts.get("label-2")).toEqual({
      inbox: 0,
      unread: 0,
      unreadViews: {
        suggestions: 0,
        important: 0,
        waiting: 0,
        fyi: 0,
        done: 0,
        spam: 0,
        trash: 0
      },
      actionableUnread: 0,
      done: 0,
      suggested: 0,
      views: {
        suggestions: 0,
        important: 0,
        waiting: 0,
        fyi: 0,
        done: 0,
        spam: 0,
        trash: 0
      }
    });
  });

  it("throws when the RPC returns an error", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "connection failed" } });

    const label: EmailLabelSummary = {
      id: "label-1",
      slug: "clients",
      name: "Clients",
      kind: "custom",
      description: "",
      routingInstructions: "",
      counterexamples: "",
      applicationMode: "auto",
      status: "active",
      createdBy: "user",
      isPinned: true,
      isHidden: false,
      showInUnfilteredInbox: true
    };

    await expect(getEmailLabelCounts("user-1", [label])).rejects.toThrow("connection failed");
  });
  it("rejects a pre-migration RPC response instead of treating missing unread buckets as zero", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ label_id: "label-1", total: 1, applied: 1, suggested: 0, dismissed: 0, inbox: 1, unread: 1, actionable_unread: 1, done: 0, suggestions: 1, important: 0, waiting: 0, fyi: 0, spam: 0, trash: 0 }],
      error: null
    });
    const label = { id: "label-1" } as EmailLabelSummary;
    await expect(getEmailLabelCounts("user-1", [label])).rejects.toThrow("Category unread workflow counts are unavailable");
  });

});
