import { afterEach, describe, expect, it, vi } from "vitest";
import { clearConditionalFetchCache, conditionalFetch } from "./conditional-fetch";

const tagged = (body: unknown, etag = '"t1"') =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", etag } });

afterEach(() => {
  clearConditionalFetchCache();
  vi.unstubAllGlobals();
});

describe("conditionalFetch", () => {
  it("keeps the caller's fetch arity on a first read", async () => {
    const fetchMock = vi.fn(async () => tagged({ a: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    await conditionalFetch("/api/x");
    await conditionalFetch("/api/y", { cache: "no-store" });
    expect(fetchMock.mock.calls[0]).toEqual(["/api/x"]);
    expect(fetchMock.mock.calls[1]).toEqual(["/api/y", { cache: "no-store" }]);
  });

  it("revalidates with If-None-Match and answers a 304 from memory", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tagged({ a: 1 }))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"t1"' } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await (await conditionalFetch("/api/x", { cache: "no-store" })).json()).toEqual({ a: 1 });
    const second = await conditionalFetch("/api/x", { cache: "no-store" });
    const init = fetchMock.mock.calls[1][1] as RequestInit;
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("if-none-match")).toBe('"t1"');
    expect(second.status).toBe(200);
    expect(second.ok).toBe(true);
    expect(await second.json()).toEqual({ a: 1 });
  });

  it("replaces the remembered body when the content changes", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(tagged({ a: 1 }, '"t1"'))
      .mockResolvedValueOnce(tagged({ a: 2 }, '"t2"'))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    vi.stubGlobal("fetch", fetchMock);
    await conditionalFetch("/api/x");
    expect(await (await conditionalFetch("/api/x")).json()).toEqual({ a: 2 });
    expect(await (await conditionalFetch("/api/x")).json()).toEqual({ a: 2 });
    expect(new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers).get("if-none-match")).toBe('"t2"');
  });

  it("keeps the caller's headers and abort signal", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValueOnce(tagged({ a: 1 })).mockResolvedValueOnce(new Response(null, { status: 304 }));
    vi.stubGlobal("fetch", fetchMock);
    await conditionalFetch("/api/x");
    await conditionalFetch("/api/x", { headers: { Accept: "application/json" }, signal: controller.signal });
    const init = fetchMock.mock.calls[1][1] as RequestInit;
    expect(new Headers(init.headers).get("accept")).toBe("application/json");
    expect(init.signal).toBe(controller.signal);
  });

  it("forgets a URL whose answer stops carrying a tag, and passes errors through", async () => {
    const error = new Response(JSON.stringify({ error: "no" }), { status: 500 });
    const fetchMock = vi.fn().mockResolvedValueOnce(tagged({ a: 1 })).mockResolvedValueOnce(error).mockResolvedValueOnce(tagged({ a: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    await conditionalFetch("/api/x");
    expect(await conditionalFetch("/api/x")).toBe(error);
    await conditionalFetch("/api/x");
    expect(fetchMock.mock.calls[2]).toEqual(["/api/x"]);
  });

  it("passes untagged responses, including test doubles without headers, through untouched", async () => {
    const plain = { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    const fetchMock = vi.fn().mockResolvedValue(plain);
    vi.stubGlobal("fetch", fetchMock);
    expect(await conditionalFetch("/api/x")).toBe(plain);
    expect(await conditionalFetch("/api/x")).toBe(plain);
    expect(fetchMock.mock.calls[1]).toEqual(["/api/x"]);
  });
});
