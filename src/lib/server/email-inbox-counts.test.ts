import { beforeEach, describe, expect, it, vi } from "vitest";
import { getInboxCountBundle } from "./email-inbox-counts";
import { encodeEmailSearch } from "@/lib/email-search";

const mockRpc = vi.fn();

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({ rpc: mockRpc })
}));

describe("getInboxCountBundle", () => {
  beforeEach(() => { mockRpc.mockReset(); });
  it("uses one exact search predicate with all account scopes", async () => {
    mockRpc.mockResolvedValue({ data: { counts: { important: 551 }, unreadCounts: { important: 12 } }, error: null });
    const spec = { text: "", filename: "合同", fileType: "pdf" as const };
    const result = await getInboxCountBundle("owner", { accountIds: ["b", "a"], workflows: ["important"], query: encodeEmailSearch(spec) });
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("om_search_inbox_counts", expect.objectContaining({ p_spec: spec, p_user_id: "owner", p_account_ids: ["a", "b"], p_workflows: ["important"] }));
    expect(result.counts.important).toBe(551);
  });

  it("sums disjoint account scopes and preserves marker presence and filters", async () => {
    mockRpc.mockImplementation(async (_name, args) => ({data:{counts:{important:args.p_account_id === "a" ? 3 : 5},unreadCounts:{important:2},hasPinned:args.p_account_id === "a",hasUnpinned:args.p_account_id === "b"},error:null}));
    const result = await getInboxCountBundle("owner", {accountIds:["b","a","a"],workflows:["important"],label:["client"],query:"contract"});
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith("om_account_inbox_count_bundle", expect.objectContaining({p_user_id:"owner",p_account_id:"a",p_categories:["client"],p_query:"contract"}));
    expect(result).toMatchObject({counts:{important:8},unreadCounts:{important:4},hasPinned:true,hasUnpinned:true});
  });
  it("fails the multi-account counts if any account query fails", async () => {
    mockRpc.mockResolvedValueOnce({data:{},error:null}).mockResolvedValueOnce({data:null,error:{message:"count failure"}});
    await expect(getInboxCountBundle("owner",{accountIds:["a","b"],workflows:[]})).rejects.toThrow("count failure");
  });

  it("loads exact view counts, unread counts, and marker presence in one RPC", async () => {
    mockRpc.mockResolvedValue({
      data: {
        counts: { suggestions: 4, important: 3, waiting: 2, fyi: 1, done: 5, spam: 6, trash: 7 },
        unreadCounts: { suggestions: 2, important: 1, waiting: 0, fyi: 1, done: 0, spam: 0, trash: 0 },
        hasPinned: true,
        hasUnpinned: false
      },
      error: null
    });

    const result = await getInboxCountBundle("user-1", {
      workflows: ["suggestions", "important"],
      priority: "high",
      flag: "risk",
      flagged: true,
      label: ["brand-deals"],
      query: "contract"
    });

    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("om_inbox_scoped_count_bundle", {
      p_user_id: "user-1",
      p_workflows: ["suggestions", "important"],
      p_categories: ["brand-deals"],
      p_priority: "high",
      p_flag: "risk",
      p_flagged: true,
      p_query: "contract",
      p_include_outgoing: false
    });
    expect(result.counts.suggestions).toBe(4);
    expect(result.unreadCounts.suggestions).toBe(2);
    expect(result).toMatchObject({ hasPinned: true, hasUnpinned: false });
  });

  it("passes multiple label slugs via p_labels for union counts", async () => {
    mockRpc.mockResolvedValue({
      data: { counts: {}, unreadCounts: {}, hasPinned: false, hasUnpinned: false },
      error: null
    });

    await getInboxCountBundle("user-1", {
      workflows: [],
      label: ["brand-deals", "clients"]
    });

    expect(mockRpc).toHaveBeenCalledWith("om_inbox_scoped_count_bundle", expect.objectContaining({
      p_workflows: [],
      p_categories: ["brand-deals", "clients"]
    }));
  });
});
