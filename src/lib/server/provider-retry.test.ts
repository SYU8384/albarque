// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { callDirectModel } from "./direct-provider";
import { retryingFetch } from "./provider-retry";

afterEach(() => vi.unstubAllEnvs());
const busy = (status: number, retryAfter = "0.001") => new Response("busy", { status, headers: { "retry-after": retryAfter } });

it("tries a busy provider again", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(busy(429)).mockResolvedValueOnce(busy(529)).mockResolvedValueOnce(new Response("ok"));
  expect((await retryingFetch(fetcher)("https://provider.test", {})).status).toBe(200);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([
  ["after two retries", 503, "0.001", 3],
  ["for a refusal", 401, "0.001", 1],
  ["when asked to wait a long time", 429, "600", 1],
])("gives the reply back %s", async (_name, status, retryAfter, calls) => {
  const fetcher = vi.fn().mockImplementation(async () => busy(status, retryAfter));
  expect((await retryingFetch(fetcher)("https://provider.test", {})).status).toBe(status);
  expect(fetcher).toHaveBeenCalledTimes(calls);
});

it("retries model calls in the desktop app only", async () => {
  const input = { connection: { baseUrl: "https://provider.test/v1", apiKey: "k" }, model: "m", messages: [], signal: AbortSignal.timeout(5000) };
  const fetcher = vi.fn().mockImplementation(async () => busy(429));
  await expect(callDirectModel(input, fetcher)).rejects.toMatchObject({ code: "rate_limited" });
  expect(fetcher).toHaveBeenCalledTimes(1);
  vi.stubEnv("ALBARQUE_DESKTOP", "1");
  await expect(callDirectModel(input, fetcher)).rejects.toMatchObject({ code: "rate_limited" });
  expect(fetcher).toHaveBeenCalledTimes(4);
});
