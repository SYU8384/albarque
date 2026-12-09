// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../../scripts/update-ai-catalog.mjs";
import { aiCatalogProvider, aiCatalogSummaries, BUNDLED_AI_CATALOG, resolveCatalogModel, setAiCatalog } from "./ai-catalog";

const model = (id: string, extra: object = {}) => ({ id, name: id.toUpperCase(), tool_call: true, modalities: { output: ["text"] }, limit: { context: 1000 }, ...extra });
type Built = { id: string; baseUrl?: string; protocol?: string; models: Array<Record<string, unknown> & { id: string }> };

describe("buildCatalog", () => {
  const built = buildCatalog({
    gateway: {
      id: "gateway", name: "Gateway", npm: "@ai-sdk/openai-compatible", api: "https://gateway.example/v1/",
      models: {
        chat: model("chat"),
        "claude-like": model("claude-like", { provider: { npm: "@ai-sdk/anthropic", api: "https://gateway.example/anthropic/v1" } }),
        "gpt-like": model("gpt-like", { provider: { npm: "@ai-sdk/openai", api: "https://gateway.example/v1" } }),
        gemini: model("gemini", { provider: { npm: "@ai-sdk/google", api: "https://gateway.example/google/v1beta" } }),
        old: model("old", { status: "deprecated" }),
        embed: model("embed", { type: "embedding" }),
        picture: model("picture", { modalities: { output: ["image"] } }),
        quiet: model("quiet", { tool_call: false }),
      },
    },
    openai: { id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", models: { "gpt-6-luna": model("gpt-6-luna") } },
    bedrock: { id: "bedrock", name: "Bedrock", npm: "@ai-sdk/amazon-bedrock", models: { a: model("a") } },
  });
  const providers = built.providers as Built[];
  const gateway = providers.find((p) => p.id === "gateway")!;

  it("keeps providers Albarque can call, with their address and format", () => {
    expect(providers.map((p) => p.id).sort()).toEqual(["gateway", "ollama", "openai"]);
    expect(gateway).toMatchObject({ baseUrl: "https://gateway.example/v1", protocol: "openai" });
    expect(providers.find((p) => p.id === "openai")).toMatchObject({ baseUrl: "https://api.openai.com/v1", protocol: "openai-responses" });
    expect(built).toMatchObject({ source: "https://models.dev", license: expect.stringContaining("MIT") });
  });

  it("keeps a gateway model served in another format, and drops what it can't call", () => {
    const byId = Object.fromEntries(gateway.models.map((m) => [m.id, m]));
    expect(Object.keys(byId).sort()).toEqual(["chat", "claude-like", "gpt-like", "quiet"]);
    expect(byId["claude-like"]).toMatchObject({ baseUrl: "https://gateway.example/anthropic/v1", protocol: "anthropic" });
    expect(byId["gpt-like"]).toMatchObject({ protocol: "openai-responses" });
    expect(byId["gpt-like"].baseUrl).toBeUndefined();
    expect(byId.quiet.toolCall).toBe(false);
    expect(byId.chat).toEqual({ id: "chat", name: "CHAT", toolCall: true, context: 1000 });
  });
});

describe("providers that refuse Albarque", () => {
  it("leaves out OpenCode Go and OpenCode's free models, also from a list an earlier version cached", () => {
    const built = buildCatalog({
      "opencode-go": { id: "opencode-go", name: "OpenCode Go", npm: "@ai-sdk/openai-compatible", api: "https://opencode.ai/inference/go/openai/v1", models: { m: { id: "m", name: "M", modalities: { output: ["text"] } } } },
      opencode: { id: "opencode", name: "OpenCode Zen", npm: "@ai-sdk/openai-compatible", api: "https://opencode.ai/inference/openai/v1", models: {
        paid: { id: "paid", name: "Paid", modalities: { output: ["text"] } }, gift: { id: "gift-free", name: "Gift", modalities: { output: ["text"] } } } },
    });
    expect((built.providers as Built[]).map((p) => p.id)).toEqual(["ollama", "opencode"]);
    expect((built.providers as Built[]).find((p) => p.id === "opencode")!.models.map((m) => m.id)).toEqual(["paid"]);
    const cached = { ...BUNDLED_AI_CATALOG, providers: [...BUNDLED_AI_CATALOG.providers,
      { id: "opencode-go", name: "OpenCode Go", baseUrl: "https://opencode.ai/inference/go/openai/v1", protocol: "openai" as const, models: [] }] };
    setAiCatalog(cached);
    try {
      expect(aiCatalogProvider("opencode-go")).toBeUndefined();
      expect(aiCatalogProvider("opencode")!.models.some((m) => m.id.endsWith("-free"))).toBe(false);
    } finally { setAiCatalog(BUNDLED_AI_CATALOG); }
  });
});

describe("the bundled catalog", () => {
  it("offers the main providers first", () => {
    expect(aiCatalogSummaries().slice(0, 4).map((p) => p.id)).toEqual(["openai", "anthropic", "openrouter", "ollama"]);
    expect(aiCatalogSummaries().find((p) => p.id === "ollama")).toMatchObject({ local: true, baseUrl: "http://localhost:11434/v1" });
  });

  it("uses https everywhere except servers on this computer", () => {
    for (const provider of aiCatalogSummaries()) {
      const urls = [provider.baseUrl, ...aiCatalogProvider(provider.id)!.models.flatMap((m) => (m.baseUrl ? [m.baseUrl] : []))];
      for (const url of urls) expect(url.startsWith("https://") || provider.local, `${provider.id} ${url}`).toBe(true);
    }
  });

  it("sends a model the catalog doesn't list to the provider's address", () => {
    expect(resolveCatalogModel(aiCatalogProvider("openrouter")!, "not-listed/model")).toEqual({ baseUrl: "https://openrouter.ai/api/v1", protocol: "openai", toolCall: null });
  });
});
