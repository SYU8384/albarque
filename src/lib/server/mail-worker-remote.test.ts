import { describe, it, expect, vi } from "vitest";
import { runRemoteMailBatch } from "./mail-worker-remote";
describe("private remote mailbox scheduler", () => {
  it("drains bounded sync-only jobs and stops when no account is due", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ results: [{ id: "one" }] }))
      .mockResolvedValueOnce(Response.json({ results: [] }));
    expect(await runRemoteMailBatch("https://app.albarque.com", "private-token", fetcher)).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, options] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://app.albarque.com/api/internal/mail-sync");
    expect(JSON.parse(options.body)).toEqual({ operation: "sync" });
    expect(options.redirect).toBe("error");
  });
  it("reports an empty cycle after exactly one request", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ results: [] }));
    expect(await runRemoteMailBatch("https://app.albarque.com", "token", fetcher)).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("classifies HTTP and transport failures without including private error details", async () => {
    const origin = "https://app.albarque.com";
    const http = vi.fn().mockResolvedValue(new Response("private", { status: 503 }));
    await expect(runRemoteMailBatch(origin, "token", http)).rejects.toMatchObject({ reason: "http", status: 503 });
    const timeout = vi.fn().mockRejectedValue(new DOMException("private", "TimeoutError"));
    await expect(runRemoteMailBatch(origin, "token", timeout)).rejects.toMatchObject({ reason: "timeout", message: "Private mailbox synchronization failed." });
    const invalid = vi.fn().mockResolvedValue(new Response("private"));
    await expect(runRemoteMailBatch(origin, "token", invalid)).rejects.toMatchObject({ reason: "invalid_response" });
  });
  it("caps a busy cycle at twenty account batches", async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ results: [{ id: "one" }] })));
    expect(await runRemoteMailBatch("https://app.albarque.com", "token", fetcher)).toBe(20);
    expect(fetcher).toHaveBeenCalledTimes(20);
  });
  it.each(["http://app.albarque.com", "https://user:pass@app.albarque.com"])("rejects unsafe scheduler origin %s", async origin => {
    const fetcher = vi.fn();
    await expect(runRemoteMailBatch(origin, "token", fetcher)).rejects.toThrow("configuration");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("fails closed without the private token", async () => {
    await expect(runRemoteMailBatch("https://app.albarque.com", "")).rejects.toThrow("configuration");
  });
  it.each([401, 503])("redacts server errors (%s)", async status => {
    const fetcher = vi.fn().mockResolvedValue(new Response("secret upstream detail", { status }));
    await expect(runRemoteMailBatch("https://app.albarque.com", "token", fetcher)).rejects.toThrow("Private mailbox synchronization failed.");
  });
  it("does not mistake disabled rollout for successful polling", async () => {
    await expect(runRemoteMailBatch("https://app.albarque.com", "token", vi.fn().mockResolvedValue(Response.json({ enabled: false })))).rejects.toThrow("not enabled");
  });
});
