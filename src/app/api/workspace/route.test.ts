// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ full: vi.fn(), content: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: m.auth, authApiErrorResponse: () => undefined }));
vi.mock("@/lib/server/workspace-store", () => ({ getWorkspaceForUser: m.full, getWorkspaceContentForUser: m.content, updateWorkspaceSettings: vi.fn() }));
import { GET } from "./route";
beforeEach(() => { vi.clearAllMocks(); m.auth.mockResolvedValue({ id: "owner" }); m.full.mockResolvedValue({ notes: [] }); m.content.mockResolvedValue({ notes: [] }); });
it("uses the authenticated owner for a private startup projection", async () => {
  const response = await GET(new NextRequest("http://localhost/api/workspace?projection=startup&userId=other"));
  expect(m.full).toHaveBeenCalledWith("owner", undefined, { projection: "startup" });
  expect(await response.json()).toMatchObject({ ownerId: "owner", contentDeferred: true });
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
});
it("fetches only content for an authenticated content request", async () => {
  const response = await GET(new NextRequest("http://localhost/api/workspace?projection=content"));
  expect(m.content).toHaveBeenCalledWith("owner");
  expect(m.full).not.toHaveBeenCalled();
  expect(await response.json()).toEqual({ ownerId: "owner", content: { notes: [] } });
});
it("preserves full-workspace reads for existing consumers", async () => {
  await GET(new NextRequest("http://localhost/api/workspace"));
  expect(m.full).toHaveBeenCalledWith("owner");
});
