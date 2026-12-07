import { afterEach, expect, it, vi } from "vitest";
import { postOpenClawChatCompletion } from "./openclaw-gateway";
afterEach(() => vi.unstubAllGlobals());
const input = {
  selection: {
    modelRef: "minimax/fixture",
    connection: { runtime_ref: "fixture", applied_version: 1 },
  },
  sessionKey: "fixture",
  body: "{}",
};
it("negotiates buffered heartbeats and unwraps the final completion", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(
        "  \n" +
          JSON.stringify({
            status: 200,
            actualModel: "minimax/fixture",
            body: { choices: [{ message: { content: "done" } }] },
          }),
        { headers: { "content-type": "application/vnd.openclaw.chat-result+json" } },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const result = await postOpenClawChatCompletion(
    { OPENCLAW_GATEWAY_URL: "http://gateway" },
    input,
  );
  expect(fetch.mock.calls[0][1].headers.Accept).toBe("application/vnd.openclaw.chat-result+json");
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.response.headers.get("x-openclaw-actual-model")).toBe("minimax/fixture");
    expect(await result.response.json()).toEqual({ choices: [{ message: { content: "done" } }] });
  }
});
it("preserves a post-heartbeat failure instead of treating HTTP 200 as success", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 502,
            body: { error: { code: "rate_limited", before_inference: false } },
          }),
          { headers: { "content-type": "application/vnd.openclaw.chat-result+json" } },
        ),
      ),
  );
  expect(
    await postOpenClawChatCompletion({ OPENCLAW_GATEWAY_URL: "http://gateway" }, input),
  ).toEqual({ ok: false, status: 502, code: "rate_limited", beforeInference: false });
});

it("accepts a legacy gateway response during a gateway-first rollout", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ choices: [] })));
  const result = await postOpenClawChatCompletion(
    { OPENCLAW_GATEWAY_URL: "http://gateway" },
    input,
  );
  expect(result.ok && (await result.response.json())).toEqual({ choices: [] });
});
it.each([
  { status: 200 },
  { status: 302, body: {} },
  { status: 200, body: [], actualModel: 5 },
  { status: 200, body: {}, actualModel: 5 },
])("rejects malformed completion envelopes without replay", async (envelope) => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify(envelope), {
        headers: { "content-type": "application/vnd.openclaw.chat-result+json" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  await expect(
    postOpenClawChatCompletion({ OPENCLAW_GATEWAY_URL: "http://gateway" }, input),
  ).rejects.toThrow("Invalid gateway completion envelope");
  expect(fetch).toHaveBeenCalledTimes(1);
});
