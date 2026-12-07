// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebFetchError } from "./local-web-fetch";
import { WebSearchError } from "./local-web-search";

const mocks = vi.hoisted(() => ({ fetchPage: vi.fn(), search: vi.fn() }));
vi.mock("./local-web-fetch", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-web-fetch")>(), fetchPublicPage: mocks.fetchPage }));
vi.mock("./local-web-search", async (importOriginal) => ({ ...await importOriginal<typeof import("./local-web-search")>(), localWebSearch: mocks.search }));

const { invokeProductWebTool, ProductWebToolError } = await import("./product-web-tools");
const desktop = { ALBARQUE_DESKTOP: "1" };
let n = 0;
const call = (tool: "web_search" | "web_fetch", args: Record<string, unknown>, extra: { idempotencyKey?: string; urlPolicy?: "updates-links" } = {}) =>
  invokeProductWebTool({ agentId: "a", sessionKey: "s", tool, args, idempotencyKey: extra.idempotencyKey ?? `key-${++n}`, urlPolicy: extra.urlPolicy }, desktop);

beforeEach(() => { mocks.fetchPage.mockReset(); mocks.search.mockReset(); });

describe("web tools in the desktop app", () => {
  it("searches and reads on this computer, with no research gateway", async () => {
    const gateway = vi.fn();
    vi.stubGlobal("fetch", gateway);
    mocks.search.mockResolvedValue({ query: "grants", results: [] });
    mocks.fetchPage.mockResolvedValue({ url: "https://example.com/", title: "T", text: "Body" });
    expect(await call("web_search", { query: " grants ", count: 50 })).toEqual({ query: "grants", results: [] });
    expect(mocks.search).toHaveBeenCalledWith(expect.objectContaining({ query: "grants", count: 10 }));
    expect(await call("web_fetch", { url: "https://example.com/", maxChars: 99_999 })).toMatchObject({ text: "Body" });
    expect(mocks.fetchPage).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/", maxChars: 20_000, allow: undefined }));
    expect(gateway).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("returns the saved result when a step retries with the same key", async () => {
    mocks.search.mockResolvedValue({ query: "q", results: [] });
    await call("web_search", { query: "q" }, { idempotencyKey: "same" });
    await call("web_search", { query: "q" }, { idempotencyKey: "same" });
    expect(mocks.search).toHaveBeenCalledOnce();
  });

  it("refuses unsafe addresses before any request", async () => {
    await expect(call("web_fetch", { url: "http://127.0.0.1/admin" })).rejects.toMatchObject({ retryable: false });
    await expect(call("web_search", { query: "" })).rejects.toBeInstanceOf(ProductWebToolError);
    await expect(call("web_search", { query: "q" }, { urlPolicy: "updates-links" })).rejects.toThrow(/not safe for automatic fetching/);
    expect(mocks.fetchPage).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("passes the update-link rule to every address on the way", async () => {
    mocks.fetchPage.mockResolvedValue({ url: "https://example.com/", title: "", text: "" });
    await call("web_fetch", { url: "https://example.com/post" }, { urlPolicy: "updates-links" });
    expect(mocks.fetchPage.mock.calls[0][0].allow).toBeTypeOf("function");
  });

  it("turns reading and search failures into tool errors", async () => {
    mocks.fetchPage.mockRejectedValue(new WebFetchError("The page answered HTTP 503.", true));
    await expect(call("web_fetch", { url: "https://example.com/" })).rejects.toMatchObject({ message: "The page answered HTTP 503.", retryable: true });
    mocks.search.mockRejectedValueOnce(new WebSearchError("search_unavailable"));
    await expect(call("web_search", { query: "q" })).rejects.toMatchObject({ message: expect.stringContaining("Brave Search or Tavily key"), retryable: false });
    mocks.search.mockRejectedValueOnce(new WebSearchError("rate_limited", true));
    await expect(call("web_search", { query: "q" })).rejects.toMatchObject({ message: "Web search failed (rate_limited).", retryable: true });
  });

  it("does not save a failed result", async () => {
    mocks.search.mockRejectedValueOnce(new WebSearchError("unreachable", true)).mockResolvedValueOnce({ query: "q", results: [] });
    await expect(call("web_search", { query: "q" }, { idempotencyKey: "retry" })).rejects.toBeInstanceOf(ProductWebToolError);
    expect(await call("web_search", { query: "q" }, { idempotencyKey: "retry" })).toEqual({ query: "q", results: [] });
  });
});
