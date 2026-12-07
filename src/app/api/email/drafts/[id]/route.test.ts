import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn(),
  getEmailDraftSnapshot: vi.fn(),
  updateEmailDraft: vi.fn(),
  rejectEmailDraft: vi.fn(),
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  authApiErrorResponse: () => undefined,
}));

vi.mock("@/lib/server/email-drafts", () => ({
  getEmailDraftSnapshot: mocks.getEmailDraftSnapshot,
  updateEmailDraft: mocks.updateEmailDraft,
  rejectEmailDraft: mocks.rejectEmailDraft
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({
    status: 500,
    body: { error: error instanceof Error ? error.message : String(error) },
  })
}));

import { DELETE } from "./route";

describe("DELETE /api/email/drafts/[id]", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.rejectEmailDraft.mockResolvedValue(undefined);
  });

  it("moves an editable draft to discarded state for its owner", async () => {
    const response = await DELETE(
      new NextRequest("http://localhost/api/email/drafts/draft-1", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "draft-1" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.rejectEmailDraft).toHaveBeenCalledWith("user-1", "draft-1");
  });

  it("returns the standardized error when the draft cannot be discarded", async () => {
    mocks.rejectEmailDraft.mockRejectedValue(new Error("Draft is sent and cannot be rejected."));

    const response = await DELETE(
      new NextRequest("http://localhost/api/email/drafts/draft-1", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "draft-1" }) },
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Draft is sent and cannot be rejected.",
    });
  });
});

it.each(["new", "reply", "forward"])("loads a %s draft only through the authenticated owner", async (draftKind) => {
 mocks.requireAuthenticatedUser.mockResolvedValue({id:"owner"});mocks.getEmailDraftSnapshot.mockResolvedValue({id:"11111111-1111-5111-8111-111111111111",state:"draft",draftKind});
 const {GET}=await import("./route");const id="11111111-1111-5111-8111-111111111111";
 const result=await GET(new NextRequest(`http://localhost/api/email/drafts/${id}`),{params:Promise.resolve({id})});
 expect(result.status).toBe(200);expect(result.headers.get("Cache-Control")).toBe("no-store");expect(mocks.getEmailDraftSnapshot).toHaveBeenCalledWith("owner",id);
 mocks.getEmailDraftSnapshot.mockResolvedValue(null);expect((await GET(new NextRequest(`http://localhost/api/email/drafts/${id}`),{params:Promise.resolve({id})})).status).toBe(404);
});
it("rejects a save from a stale signed-in owner before patching",async()=>{
 mocks.requireAuthenticatedUser.mockResolvedValue({id:"owner"});mocks.updateEmailDraft.mockClear();const {PATCH}=await import("./route");
 const request=new NextRequest("http://localhost/api/email/drafts/draft",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedOwnerId:"previous-owner",suggestedReply:"Private prior text"})});
 expect((await PATCH(request,{params:Promise.resolve({id:"draft"})})).status).toBe(409);expect(mocks.updateEmailDraft).not.toHaveBeenCalled();
});