import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyBulkEmailMessageAction: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "user-1", email: "user@example.com" }),
  authApiErrorResponse: () => undefined
}));

vi.mock("@/lib/server/email-commands", () => ({
  applyBulkEmailMessageAction: mocks.applyBulkEmailMessageAction
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));

import { POST } from "./route";

beforeEach(() => {
  mocks.applyBulkEmailMessageAction.mockReset().mockResolvedValue({ updatedCount: 226, updated: [], skipped: [], errors: [] });
});

describe("POST /api/email/messages/bulk", () => {
  it("adds or removes a category on the named messages and requires the category", async () => {
    const messageIds = ["11111111-1111-4111-8111-111111111111"];
    const send = (body: unknown) => POST(new Request("http://localhost/api/email/messages/bulk", { method: "POST", body: JSON.stringify(body) }) as never);
    const added = await send({ action: "add_category", messageIds, labelId: " label-1 " });
    expect(added.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1", { action: "add_category", messageIds, labelId: "label-1" });
    expect((await send({ action: "remove_category", messageIds })).status).toBe(400);
  });

  it("preserves the selected account scope in all-matching actions", async () => {
    const accountIds=["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"];
    const query={accountIds,workflows:[],category:[],priority:"all",flag:"all",flagged:false,q:""};
    const response=await POST(new Request("http://localhost/api/email/messages/bulk",{method:"POST",body:JSON.stringify({action:"mark_read",selection:{mode:"query",query,excludedMessageIds:[]}})}) as never);
    expect(response.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1",expect.objectContaining({selection:expect.objectContaining({query:expect.objectContaining({accountIds})})}));
    const invalid=await POST(new Request("http://localhost/api/email/messages/bulk",{method:"POST",body:JSON.stringify({action:"mark_read",selection:{mode:"query",query:{...query,accountIds:["invalid"]},excludedMessageIds:[]}})}) as never);
    expect(invalid.status).toBe(400);
  });
  it("accepts all-matching query selection for mark-read", async () => {
    const selection = {
      mode: "query",
      query: { workflows: ["fyi", "important"], category: ["hollin"], priority: "all", flag: "all", flagged: false, unread: false, q: "newsletter" },
      excludedMessageIds: ["11111111-1111-4111-8111-111111111111"]
    };
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({ action: "mark_read", selection })
    }) as never);

    expect(response.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1", { action: "mark_read", selection: { ...selection, query: { ...selection.query, sort: "newest" } } });
  });

  it("accepts a comma-separated legacy category string for query read selection", async () => {
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({
        action: "mark_read",
        selection: {
          mode: "query",
          query: { view: "fyi", category: "q:important,brand-deals,clients", priority: "all", flag: "all", flagged: false, q: "" },
          excludedMessageIds: []
        }
      })
    }) as never);

    expect(response.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1", {
      action: "mark_read",
      selection: expect.objectContaining({
        mode: "query",
        query: expect.objectContaining({
          workflows: ["fyi", "important"],
          category: ["brand-deals", "clients"]
        })
      })
    });
  });

  it("rejects query selection for workflow-changing actions", async () => {
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({
        action: "move_done",
        selection: { mode: "query", query: { workflows: ["fyi"], category: [], priority: "all", flag: "all", q: "" }, excludedMessageIds: [] }
      })
    }) as never);

    expect(response.status).toBe(400);
    expect(mocks.applyBulkEmailMessageAction).not.toHaveBeenCalled();
  });

  it.each(["flag", "unflag", "pin", "unpin"] as const)("accepts explicit IDs for bulk %s", async (action) => {
    const messageIds = ["11111111-1111-4111-8111-111111111111"];
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({ action, messageIds })
    }) as never);

    expect(response.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1", { action, messageIds });
  });

  it("rejects query selection for marker actions", async () => {
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", {
      method: "POST",
      body: JSON.stringify({
        action: "flag",
        selection: {
          mode: "query",
          query: { workflows: ["fyi"], category: [], priority: "all", flag: "all", flagged: false, q: "" },
          excludedMessageIds: []
        }
      })
    }) as never);

    expect(response.status).toBe(400);
    expect(mocks.applyBulkEmailMessageAction).not.toHaveBeenCalled();
  });
});

describe("POST /api/email/messages/bulk mute", () => {
  it.each(["mute", "unmute"])("accepts %s for named messages only", async (action) => {
    const ids = ["11111111-1111-4111-8111-111111111111"];
    const response = await POST(new Request("http://localhost/api/email/messages/bulk", { method: "POST", body: JSON.stringify({ action, messageIds: ids }) }) as never);
    expect(response.status).toBe(200);
    expect(mocks.applyBulkEmailMessageAction).toHaveBeenCalledWith("user-1", { action, messageIds: ids });
    const query = { workflows: [], category: [], priority: "all", flag: "all", flagged: false, q: "" };
    const whole = await POST(new Request("http://localhost/api/email/messages/bulk", { method: "POST", body: JSON.stringify({ action, selection: { mode: "query", query, excludedMessageIds: [] } }) }) as never);
    expect(whole.status).toBe(400);
  });
});
