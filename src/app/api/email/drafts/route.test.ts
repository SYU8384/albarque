import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn(),
  listPendingEmailDrafts: vi.fn(),
  listEmailMailboxDrafts: vi.fn(),
  createStandaloneEmailDraft: vi.fn()
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  authApiErrorResponse: () => undefined
}));

vi.mock("@/lib/server/email-drafts", () => ({
  listPendingEmailDrafts: mocks.listPendingEmailDrafts,
  listEmailMailboxDrafts: mocks.listEmailMailboxDrafts,
  createStandaloneEmailDraft: mocks.createStandaloneEmailDraft
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));

describe("/api/email/drafts standalone mailbox", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
  });

  it("lists every active draft type for the Drafts mailbox", async () => {
    mocks.listEmailMailboxDrafts.mockResolvedValue([{ id: "draft-new" }]);
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost/api/email/drafts?mailbox=drafts"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ drafts: [{ id: "draft-new" }] });
    expect(mocks.listEmailMailboxDrafts).toHaveBeenCalledWith("user-1", "drafts");
    expect(response.headers.get("Server-Timing")).toMatch(/^mailbox;dur=\d+(\.\d+)?$/);
  });

  it("creates a standalone composed email draft", async () => {
    mocks.createStandaloneEmailDraft.mockResolvedValue({ id: "draft-new", draftKind: "new" });
    const { POST } = await import("./route");
    const response = await POST(new NextRequest("http://localhost/api/email/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toEmail: "recipient@example.com", subject: "Hello", body: "Hi" })
    }));
    expect(response.status).toBe(201);
    expect(mocks.createStandaloneEmailDraft).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1", toEmail: "recipient@example.com", subject: "Hello", body: "Hi"
    }));
  });
});

it("ignores a caller-authored owner and rejects a stale editor owner", async () => {
 mocks.requireAuthenticatedUser.mockResolvedValue({id:"user-1"});
 mocks.createStandaloneEmailDraft.mockResolvedValue({id:"draft-new"});
 const {POST}=await import("./route");
 const request=(body:unknown)=>new NextRequest("http://localhost/api/email/drafts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 await POST(request({userId:"another-user",body:"My email"}));
 expect(mocks.createStandaloneEmailDraft).toHaveBeenLastCalledWith(expect.objectContaining({userId:"user-1",body:"My email"}));
 mocks.createStandaloneEmailDraft.mockClear();
 expect((await POST(request({expectedOwnerId:"another-user",body:"Old account text"}))).status).toBe(409);
 expect(mocks.createStandaloneEmailDraft).not.toHaveBeenCalled();
});