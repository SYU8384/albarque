import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  listInboxMessagesWithTiming: vi.fn(),
  listRoutedEmailMessages: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => {
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (error instanceof Error && error.message === "Authentication required.") {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  }
}));

vi.mock("@/lib/server/email-inbox-projection", () => ({
  listInboxMessagesWithTiming: mocks.listInboxMessagesWithTiming,
  listRoutedEmailMessages: mocks.listRoutedEmailMessages
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) }
  })
}));

import { GET } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.listInboxMessagesWithTiming.mockReset().mockResolvedValue({
    payload: { messages: [], counts: { suggestions: 0, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 } },
    timing: { query: 1, hydration: 1, counts: 1 }
  });
  mocks.listRoutedEmailMessages.mockReset().mockResolvedValue([]);
});

describe("GET /api/email/messages", () => {
  it("passes repeated account IDs as one normalized multi-account scope", async () => {
    const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
    const response=await GET(new NextRequest(`http://localhost/api/email/messages?inbox=true&accountId=${b}&accountId=${a}`));
    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1",expect.objectContaining({accountIds:[a,b]}));
    const invalid=await GET(new NextRequest(`http://localhost/api/email/messages?inbox=true&accountId=${a}&accountId=invalid`));
    expect(invalid.status).toBe(400);
  });
  it("passes workflow and custom-category lanes separately for canonical Inbox requests", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?inbox=true&workflow=important&workflow=waiting&category=hollin&category=urbanism")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      workflows: ["important", "waiting"],
      label: ["hollin", "urbanism"]
    }));
    expect(mocks.listRoutedEmailMessages).not.toHaveBeenCalled();
  });

  it("treats an Inbox request with neither lane selected as all visible mail", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?inbox=true&limit=50")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      workflows: [],
      label: []
    }));
  });

  it("normalizes legacy view and q category tokens into the workflow lane", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?view=suggestions&category=q:important&category=hollin")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      workflows: ["suggestions", "important"],
      label: ["hollin"]
    }));
  });

  it("passes label, priority, and flag filters to listInboxMessagesWithTiming for view mode", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?view=suggestions&label=brand-deals&priority=high&flag=security")
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Server-Timing")).toMatch(/auth;dur=\d+(\.\d+)?, inbox-query;dur=\d+(\.\d+)?, inbox-hydration;dur=\d+(\.\d+)?, inbox-counts;dur=\d+(\.\d+)?, inbox;dur=\d+(\.\d+)?, total;dur=\d+(\.\d+)?/);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", {
      workflows: ["suggestions"],
      action: undefined,
      sort: "newest",
      cursor: undefined,
      includeCounts: undefined,
      limit: undefined,
      label: ["brand-deals"],
      priority: "high",
      flag: "security",
      flagged: false,
      unread: false,
      workQueue: undefined,
      includeOutgoing: false
    });
  });

  it("passes label, priority, and flag filters to listRoutedEmailMessages for legacy list mode", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?label=clients&priority=medium&flag=deadline")
    );

    expect(response.status).toBe(200);
    expect(mocks.listRoutedEmailMessages).toHaveBeenCalledWith("u1", {
      queue: undefined,
      priority: "medium",
      disposition: undefined,
      label: ["clients"],
      flag: "deadline",
      focus: false
    });
  });

  it("accepts category as a label alias for view mode", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?view=suggestions&category=brand-deals")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      label: ["brand-deals"]
    }));
  });

  it("lets cursor callers reuse previously loaded marker presence", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?inbox=true&cursor=continuation&includeCounts=false&includeMarkerPresence=false")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      cursor: "continuation",
      includeCounts: false,
      includeMarkerPresence: false,
    }));
  });

  it("passes includeCounts=false to view mode", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?view=fyi&includeCounts=false")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      includeCounts: false,
      workflows: ["fyi"]
    }));
  });

  it("passes user Flagged and Unread filters separately from technical signal flags", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?view=important&flagged=true&unread=true&flag=vip")
    );

    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({
      workflows: ["important"],
      flag: "vip",
      flagged: true,
      unread: true
    }));
  });

  it("passes valid sort values to view mode and rejects invalid values", async () => {
    const priorityResponse = await GET(
      new NextRequest("http://localhost/api/email/messages?view=suggestions&sort=priority")
    );

    expect(priorityResponse.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenLastCalledWith("u1", expect.objectContaining({
      sort: "priority",
      workflows: ["suggestions"]
    }));

    const invalidResponse = await GET(
      new NextRequest("http://localhost/api/email/messages?view=suggestions&sort=sender")
    );

    expect(invalidResponse.status).toBe(400);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledTimes(1);
  });

  it("accepts category as a label alias for legacy list mode", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/email/messages?category=clients")
    );

    expect(response.status).toBe(200);
    expect(mocks.listRoutedEmailMessages).toHaveBeenCalledWith("u1", expect.objectContaining({
      label: ["clients"]
    }));
  });

  it("passes the Snoozed and Muted views through the shared query", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages?inbox=true&conversations=true&snoozed=true&muted=true"));
    expect(response.status).toBe(200);
    expect(mocks.listInboxMessagesWithTiming).toHaveBeenCalledWith("u1", expect.objectContaining({ conversations: true, snoozed: true, muted: true }));
  });

  it.each(["priority=urgent", "flag=marketing", "category=q:retired", "accountId=invalid"])("rejects %s before listing mail", async (params) => {
    const response = await GET(new NextRequest(`http://localhost/api/email/messages?inbox=true&${params}`));
    expect(response.status).toBe(400);
    expect(mocks.listInboxMessagesWithTiming).not.toHaveBeenCalled();
  });

  it("rejects retired workflow values before listing mail", async () => {
    const response = await GET(new NextRequest("http://localhost/api/email/messages?view=retired"));

    expect(response.status).toBe(400);
    expect(mocks.listInboxMessagesWithTiming).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.authState.user = null;
    const response = await GET(new NextRequest("http://localhost/api/email/messages?view=suggestions"));

    expect(response.status).toBe(401);
    expect(mocks.listInboxMessagesWithTiming).not.toHaveBeenCalled();
  });
});
