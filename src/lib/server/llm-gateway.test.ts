import { afterEach, expect, it, vi } from "vitest";
import { llmGateway, LlmGatewayError } from "./llm-gateway";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps a malformed successful gateway response uncertain", async () => {
  vi.stubEnv("ALBARQUE_AGENT_RUNTIME","openclaw");
  vi.stubEnv("OPENCLAW_GATEWAY_URL", "https://gateway.example.test");
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }))));
  await expect(llmGateway("configure", { credential: "secret" })).rejects.toMatchObject({
    uncertain: true,
    code: undefined,
  } satisfies Partial<LlmGatewayError>);
});

it("only exposes allowlisted gateway error codes", async () => {
  vi.stubEnv("ALBARQUE_AGENT_RUNTIME","openclaw");
  vi.stubEnv("OPENCLAW_GATEWAY_URL", "https://gateway.example.test");
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "test-token");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, errorCode: "private_provider_detail" }), { status: 400 }),
    ),
  );
  await expect(llmGateway("test", {})).rejects.toMatchObject({ uncertain: false, code: undefined });
});
