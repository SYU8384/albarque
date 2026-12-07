import { describe, expect, it } from "vitest";
import { withEtag } from "./conditional-response";

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...init?.headers } });
const get = (headers?: Record<string, string>) => new Request("https://app.test/api/x", { headers });

describe("withEtag", () => {
  it("tags a JSON read and keeps its body, status and headers", async () => {
    const response = await withEtag(get(), json({ a: 1 }, { headers: { "Server-Timing": "total;dur=3" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toMatch(/^"[\w-]{32}"$/);
    expect(response.headers.get("server-timing")).toBe("total;dur=3");
    expect(await response.json()).toEqual({ a: 1 });
  });

  it("answers 304 with no body when the tag matches", async () => {
    const tag = (await withEtag(get(), json({ a: 1 }))).headers.get("etag")!;
    const response = await withEtag(get({ "If-None-Match": tag }), json({ a: 1 }));
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe(tag);
    expect(response.headers.get("content-type")).toBeNull();
    expect(await response.text()).toBe("");
  });

  it("accepts weak and listed tags", async () => {
    const tag = (await withEtag(get(), json([1]))).headers.get("etag")!;
    expect((await withEtag(get({ "If-None-Match": `"other", W/${tag}` }), json([1]))).status).toBe(304);
  });

  it("sends the new body when the content changed", async () => {
    const tag = (await withEtag(get(), json({ a: 1 }))).headers.get("etag")!;
    const response = await withEtag(get({ "If-None-Match": tag }), json({ a: 2 }));
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).not.toBe(tag);
    expect(await response.json()).toEqual({ a: 2 });
  });

  it("leaves non-GET, errors, non-JSON and already tagged responses alone", async () => {
    const post = new Request("https://app.test/api/x", { method: "POST" });
    const cases: Array<[Request, Response]> = [
      [post, json({ a: 1 })],
      [get(), json({ error: "x" }, { status: 500 })],
      [get(), new Response("data: 1\n\n", { headers: { "content-type": "text/event-stream" } })],
      [get(), new Response("{}", { headers: { "content-type": "application/x-ndjson" } })],
      [get(), json({ a: 1 }, { headers: { etag: '"mine"' } })],
    ];
    for (const [request, original] of cases) {
      expect(await withEtag(request, original)).toBe(original);
    }
  });
});
