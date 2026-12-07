import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeProductWebTool, isAllowedPublicFetchUrl } from "./product-web-tools";

afterEach(() => vi.unstubAllGlobals());

describe("restricted product transport tool executor", () => {
  it("allows public URLs but blocks loopback and private network fetches", () => {
    expect(isAllowedPublicFetchUrl("https://example.com/partners")).toBe(true);
    expect(isAllowedPublicFetchUrl("http://localhost:3000/secrets")).toBe(false);
    expect(isAllowedPublicFetchUrl("http://127.0.0.1/private")).toBe(false);
    expect(isAllowedPublicFetchUrl("http://10.0.0.1/private")).toBe(false);
    expect(isAllowedPublicFetchUrl("http://192.168.1.2/private")).toBe(false);
    expect(isAllowedPublicFetchUrl("file:///etc/passwd")).toBe(false);
  });

  it("sends exactly one allowlisted tool with an idempotency key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { content: [] } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await invokeProductWebTool({
      agentId: "albarque-u-test",
      sessionKey: "opportunity-scout:run-1",
      tool: "web_search",
      args: { query: "beauty creator partnerships", count: 50, secret: "ignored" },
      idempotencyKey: "search:abc",
    }, { ALBARQUE_RUNTIME_URL: "https://gateway.example", ALBARQUE_RUNTIME_TOKEN: "token" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://gateway.example/tools/invoke");
    expect(init.headers).toMatchObject({ "Idempotency-Key": "search:abc" });
    expect(JSON.parse(String(init.body))).toEqual({
      agentId: "albarque-u-test",
      sessionKey: "opportunity-scout:run-1",
      tool: "web_search",
      args: { query: "beauty creator partnerships", count: 10 },
      idempotencyKey: "search:abc",
    });
  });

  it("rejects unsafe fetch inputs before contacting product transport", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(invokeProductWebTool({
      agentId: "albarque-u-test",
      sessionKey: "opportunity-scout:run-1",
      tool: "web_fetch",
      args: { url: "http://169.254.169.254/latest/meta-data" },
      idempotencyKey: "fetch:abc",
    }, { ALBARQUE_RUNTIME_URL: "https://gateway.example", ALBARQUE_RUNTIME_TOKEN:"fixture" })).rejects.toThrow(/public HTTP/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats an in-flight idempotent result as retryable instead of an empty success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, status: "running" }), { status: 202 })));
    await expect(invokeProductWebTool({
      agentId: "albarque-u-test",
      sessionKey: "opportunity-scout:run-1",
      tool: "web_search",
      args: { query: "creator partnerships" },
      idempotencyKey: "search:running",
    }, { ALBARQUE_RUNTIME_URL: "https://gateway.example", ALBARQUE_RUNTIME_TOKEN:"fixture" })).rejects.toMatchObject({ retryable: true });
  });
});

it("requires the redirect-refusing endpoint for Updates and never downgrades an older transport",async()=>{
 const send=vi.fn().mockResolvedValue(new Response("unavailable",{status:404}));vi.stubGlobal("fetch",send);
 await expect(invokeProductWebTool({agentId:"product-user:owner",sessionKey:"product-execution:updates-links:source",tool:"web_fetch",urlPolicy:"updates-links",args:{url:"https://vercel.com/docs"},idempotencyKey:"links-fetch"},{ALBARQUE_RUNTIME_URL:"https://gateway.example",ALBARQUE_RUNTIME_TOKEN:"fixture"})).rejects.toMatchObject({retryable:false});
 expect(send).toHaveBeenCalledOnce();expect(send.mock.calls[0][0]).toBe("https://gateway.example/tools/updates-links");
});
it("rejects private action URLs before requesting an Updates fetch",async()=>{
 const send=vi.fn();vi.stubGlobal("fetch",send);
 await expect(invokeProductWebTool({agentId:"product-user:owner",sessionKey:"product-execution:updates-links:source",tool:"web_fetch",urlPolicy:"updates-links",args:{url:"https://vercel.com/reset?token=secret"},idempotencyKey:"private-fetch"},{ALBARQUE_RUNTIME_URL:"https://gateway.example",ALBARQUE_RUNTIME_TOKEN:"fixture"})).rejects.toThrow("not safe");expect(send).not.toHaveBeenCalled();
});
