import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { readPublicHttps } from "@/lib/server/public-https";
import { GET } from "./route";

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: vi.fn().mockResolvedValue({ id: "reader" }),
}));
vi.mock("@/lib/server/public-https", () => ({ readPublicHttps: vi.fn() }));

const request = new NextRequest("http://localhost/api/email/remote-image?url=https://images.example/picture");

describe("mail images", () => {
  it("returns raster bytes and only the proxy's own headers", async () => {
    vi.mocked(readPublicHttps).mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), {
      headers: { "Content-Type": "image/png", "Set-Cookie": "fixture=example" },
    }));
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("rejects active content, redirects and unavailable destinations", async () => {
    vi.mocked(readPublicHttps)
      .mockResolvedValueOnce(new Response("", { headers: { "Content-Type": "image/svg+xml" } }))
      .mockResolvedValueOnce(Response.redirect("https://images.example/other"))
      .mockRejectedValueOnce(new Error("destination unavailable"));
    expect((await GET(request)).status).toBe(415);
    expect((await GET(request)).status).toBe(415);
    expect((await GET(request)).status).toBe(502);
  });
});
