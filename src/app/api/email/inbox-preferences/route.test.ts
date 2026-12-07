import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listInboxStartupPage: vi.fn(),
  listInboxCategorySettings: vi.fn(),
  authState: { user: { id: "u1", email: "u@x" } as { id: string; email: string } | null },
  settingsRow: { user_id: "u1", inbox_category_filters: [] } as { user_id: string; inbox_category_filters: string[] } | null,
  updateResult: { error: null as { message: string } | null },
  insertResult: { error: null as { message: string } | null }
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
  listInboxStartupPage: mocks.listInboxStartupPage
}));

vi.mock("@/lib/server/email-triage-label-store", () => ({
  listInboxCategorySettings: mocks.listInboxCategorySettings
}));

type AdminClient = {
  from: (table: string) => unknown;
};

function buildAdmin(): AdminClient {
  const settingsTable = {
    select: vi.fn().mockImplementation(() => ({
      eq: vi.fn().mockImplementation(() => ({
        maybeSingle: vi.fn().mockImplementation(async () => ({ data: mocks.settingsRow, error: null }))
      }))
    })),
    update: vi.fn().mockImplementation(() => ({
      eq: vi.fn().mockImplementation(async () => mocks.updateResult)
    })),
    insert: vi.fn().mockImplementation(async () => mocks.insertResult)
  };
  return {
    from: (table: string) => (table === "workspace_settings" ? settingsTable : {})
  };
}

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => buildAdmin()
}));

import { GET, PATCH } from "./route";

beforeEach(() => {
  mocks.authState.user = { id: "u1", email: "u@x" };
  mocks.settingsRow = { user_id: "u1", inbox_category_filters: [] };
  mocks.listInboxStartupPage.mockReset();
  mocks.listInboxCategorySettings.mockReset().mockResolvedValue([]);
  mocks.updateResult = { error: null };
  mocks.insertResult = { error: null };
});

describe("/api/email/inbox-preferences", () => {
  it("returns the saved filter list", async () => {
    mocks.settingsRow = { user_id: "u1", inbox_category_filters: ["hollin", "q:important"] };
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ filters: ["hollin", "q:important"] });
  });

  it("returns an empty list when the column is missing", async () => {
    mocks.settingsRow = null;
    const response = await GET(new NextRequest("http://localhost"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ filters: [] });
  });

  it("returns the bounded first page for the signed-in saved filters", async () => {
    mocks.settingsRow = { user_id: "u1", inbox_category_filters: ["hollin", "q:important"] };
    mocks.listInboxCategorySettings.mockResolvedValue([
      { id: "custom-1", slug: "github", kind: "custom", status: "active", showInUnfilteredInbox: false },
    ]);
    const payload = { messages: [], hasPinned: false, hasUnpinned: true, nextCursor: "cursor" };
    mocks.listInboxStartupPage.mockResolvedValue({ payload, timing: { query: 25, hydration: 12 } });
    const response = await GET(new NextRequest("http://localhost/api/email/inbox-preferences?firstPage=true"));
    expect(mocks.listInboxStartupPage).toHaveBeenCalledWith("u1", ["important"], ["hollin", "!github"]);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Server-Timing")).toContain("inbox-query;dur=25.0");
    expect(await response.json()).toMatchObject({ ownerId: "u1", filters: ["hollin", "q:important"], migratedCategories: ["hollin", "!github"], firstPage: { payload } });
  });

  it("returns resolved categories when the first-page query is unavailable", async () => {
    mocks.listInboxStartupPage.mockRejectedValue(new Error("Unavailable"));
    const response = await GET(new NextRequest("http://localhost/api/email/inbox-preferences?firstPage=true"));
    expect(await response.json()).toEqual({ ownerId: "u1", filters: [], migratedCategories: [] });
  });

  it("leaves categories to the caller when settings could not be read", async () => {
    mocks.listInboxCategorySettings.mockRejectedValue(new Error("Unavailable"));
    const response = await GET(new NextRequest("http://localhost/api/email/inbox-preferences?firstPage=true"));
    expect(await response.json()).toEqual({ ownerId: "u1", filters: [] });
    expect(mocks.listInboxStartupPage).not.toHaveBeenCalled();
  });

  it("rejects invalid filter payloads", async () => {
    const response = await PATCH(new Request("http://localhost/api/email/inbox-preferences", {
      method: "PATCH",
      body: JSON.stringify({ filters: ["hollin", "??invalid??"] })
    }) as never);
    expect(response.status).toBe(422);
  });

  it("rejects unknown queue tokens", async () => {
    const response = await PATCH(new Request("http://localhost/api/email/inbox-preferences", {
      method: "PATCH",
      body: JSON.stringify({ filters: ["q:not-a-queue"] })
    }) as never);
    expect(response.status).toBe(422);
  });

  it("dedupes and writes the saved filter list", async () => {
    const response = await PATCH(new Request("http://localhost/api/email/inbox-preferences", {
      method: "PATCH",
      body: JSON.stringify({ filters: ["hollin", "hollin", "q:important"] })
    }) as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ filters: ["hollin", "q:important"] });
  });
});