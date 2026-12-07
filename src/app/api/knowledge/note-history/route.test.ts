// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: async () => ({ id: "owner" }), authApiErrorResponse: () => null }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc }) }));
import { GET } from "./route";

const id = "10000000-0000-4000-8000-000000000001";
const request = (params = "") => GET(new NextRequest("http://localhost/api/knowledge/note-history?note=" + id + params));
afterEach(() => vi.resetAllMocks());

it("returns bounded newer-first metadata without including previous note bodies in the list", async () => {
  rpc.mockResolvedValue({ data: Array.from({ length: 21 }, (_, i) => ({ version: 25 - i, title: "CV", saved_at: "date", body_md: "omitted" })) });
  const response = await request("&before=26");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("om_read_note_versions", { p_user: "owner", p_note: id, p_before: 26 });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const data = await response.json();
  expect(data.versions).toHaveLength(20);
  expect(data.versions[0]).toEqual({ version: 25, title: "CV", saved_at: "date" });
  expect(data.next).toBe(6);
});

it("reads one selected version with authenticated ownership and returns 404 for an unavailable record", async () => {
  rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [{ version: 2, body_md: "Prior text" }] });
  expect((await request("&version=2")).status).toBe(404);
  expect(rpc).toHaveBeenCalledWith("om_read_note_versions", { p_user: "owner", p_note: id, p_version: 2 });
  expect(await (await request("&version=2")).json()).toMatchObject({ version: { body_md: "Prior text" } });
});

it.each(["&before=-1", "&version=0", "&before=2&version=3", "&version=9999999999"])("rejects invalid paging %s", async params => {
  expect((await request(params)).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});