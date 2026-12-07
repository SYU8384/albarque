import { describe, expect, it, vi } from "vitest";
import { batchApprovalAction, listApprovalInbox, getApprovalDetail } from "./approval-inbox-store";
vi.mock("./review-store",()=>({getReviewPacket:vi.fn(async(_owner:string,id:string)=>({id,status:"pending"}))}));
const id = "10000000-0000-0000-0000-000000000001";
const item = {
  kind: "proposal",
  id,
  updatedAt: "2026-09-23T00:00:00Z",
  queueUpdatedAt: null,
};
describe("approval inbox API store", () => {
  it("passes owner and filters to SQL and paginates using total, not visible count", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({
        data: {
          items: Array.from({ length: 30 }, () => item),
          total: 1040,
          counts: { attention: 1040 },
        },
        error: null,
      });
    const result = await listApprovalInbox(
      "owner",
      new URLSearchParams("view=attention&cursor=990&search=contract"),
      { rpc } as never,
    );
    expect(result.nextCursor).toBe("1020");
    expect(rpc).toHaveBeenCalledWith(
      "om_approval_list",
      expect.objectContaining({
        p_user_id: "owner",
        p_offset: 990,
        p_search: "contract",
      }),
    );
  });
  it("rejects invalid cursors and views before database access", async () => {
    const rpc = vi.fn();
    for (const query of ["cursor=-1", "cursor=abc", "view=all"]) {
      await expect(
        listApprovalInbox("owner", new URLSearchParams(query), {
          rpc,
        } as never),
      ).rejects.toThrow();
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("validates the whole batch before mutation and never accepts batch approval", async () => {
    const rpc = vi.fn();
    for (const input of [
      { action: "approve", items: [item] },
      { action: "dismiss", items: [item, { ...item, id: "bad" }] },
      { action: "snooze", items: [item], until: "2020-01-01" },
    ])
      await expect(
        batchApprovalAction("owner", input, { rpc } as never),
      ).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("reports independent conflicts and errors without claiming success", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { outcome: "dismissed" }, error: null })
      .mockResolvedValueOnce({ data: { outcome: "changed" }, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "internal details" },
      });
    const result = await batchApprovalAction(
      "owner",
      { action: "dismiss", items: [item, item, item] },
      { rpc } as never,
    );
    expect(result.outcomes.map((o) => o.outcome)).toEqual([
      "dismissed",
      "changed",
      "failed",
    ]);
    expect(JSON.stringify(result)).not.toContain("internal details");
    expect(rpc).toHaveBeenCalledWith(
      "om_approval_action",
      expect.objectContaining({
        p_user_id: "owner",
        p_expected: item.updatedAt,
        p_queue_expected: null,
      }),
    );
  });
});


it("loads surviving approval metadata before hydrating a superseded link", async () => {
  const canonical="20000000-0000-4000-8000-000000000002";
  const ids: string[]=[];
  const from=vi.fn((table:string)=>{
    const filters:Record<string,unknown>={};
    const query={
      select:()=>query,
      eq:(key:string,value:unknown)=>{filters[key]=value;if(key==="id"||key==="item_id")ids.push(String(value));return query;},
      maybeSingle:async()=>({error:null,data:table==="approval_queue_items"?{id:filters.id,kind:"proposal",status:filters.id===canonical?"pending":"superseded"}:null}),
    };return query;
  });
  const rpc=vi.fn().mockResolvedValue({data:canonical,error:null});
  const detail=await getApprovalDetail("owner","proposal",id,{from,rpc} as never);
  expect(rpc).toHaveBeenCalledWith("om_suggestion_canonical",{p_user_id:"owner",p_id:id});
  expect(detail.item).toMatchObject({id:canonical,status:"pending"});
  expect(detail.proposal?.id).toBe(canonical);
  expect(ids.every(value=>value===canonical)).toBe(true);
});
