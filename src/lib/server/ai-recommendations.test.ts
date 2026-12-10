// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiCatalogProvider } from "./ai-catalog";
import {
  BUNDLED_AI_RECOMMENDATIONS, ensureAiRecommendations, parseRecommendations, parseTrainingPolicies, recommendedModel, trainingPolicy,
  RECOMMENDATIONS_URL, REFRESH_INTERVAL_MS, resetAiRecommendations, RETRY_AFTER_MS,
} from "./ai-recommendations";

const model = (id: string, toolCall = true) => ({ id, name: id, toolCall });
const START = REFRESH_INTERVAL_MS * 3;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("the built-in list", () => {
  it("names, for each provider it covers, a model the bundled catalog lists with tool calls and a price", () => {
    expect(Object.keys(BUNDLED_AI_RECOMMENDATIONS)).toEqual(expect.arrayContaining(["openai", "anthropic", "google", "deepseek"]));
    for (const id of Object.keys(BUNDLED_AI_RECOMMENDATIONS)) {
      const provider = aiCatalogProvider(id);
      expect(provider, id).toBeDefined();
      const pick = recommendedModel(id, provider!.models);
      expect(pick, id).toBeDefined();
      expect(provider!.models.find((m) => m.id === pick)?.cost, id).toBeDefined();
    }
    expect(recommendedModel("openai", aiCatalogProvider("openai")!.models)).toBe("gpt-6-luna");
    expect(recommendedModel("deepseek", aiCatalogProvider("deepseek")!.models)).toBe("deepseek-flash");
  });
});

describe("parseRecommendations", () => {
  it("keeps well-formed picks and drops the rest", () => {
    expect(parseRecommendations({ providers: {
      good: ["a", "b"], "Bad Id": ["x"], numbers: [1, 2], empty: [], mixed: ["c", 3, ""], notList: "d",
    } })).toEqual({ good: ["a", "b"], mixed: ["c"] });
    expect(parseRecommendations({ providers: [] })).toBeNull();
    expect(parseRecommendations(null)).toBeNull();
    expect(parseRecommendations({ providers: { bad: [] } })).toBeNull();
  });
});

describe("training policies", () => {
  it("rules training out only for providers whose API terms say so, with a link to the terms", () => {
    for (const id of ["openai", "anthropic", "xai", "groq"]) expect(trainingPolicy(id).policy, id).toBe("none");
    expect(trainingPolicy("google").policy).toBe("paid");
    expect(trainingPolicy("deepseek").policy).toBe("ask");
    expect(trainingPolicy("compatible")).toEqual({ policy: "ask" });
    expect(trainingPolicy("nobody")).toEqual({ policy: "ask" });
    for (const id of ["openai", "google", "deepseek"]) expect(trainingPolicy(id).url, id).toMatch(/^https:\/\//);
    // Every listed provider is one the catalog knows.
    for (const id of ["openai", "anthropic", "xai", "groq", "togetherai", "alibaba", "google", "deepseek", "mistral", "openrouter", "zai"]) expect(aiCatalogProvider(id), id).toBeDefined();
  });

  it("keeps well-formed entries and only https links", () => {
    expect(parseTrainingPolicies({ training: {
      good: { policy: "none", url: "https://good.example/terms" },
      plain: { policy: "paid", url: "http://plain.example/terms" },
      odd: { policy: "maybe" }, "Bad Id": { policy: "none" }, list: ["none"],
    } })).toEqual({ good: { policy: "none", url: "https://good.example/terms" }, plain: { policy: "paid" } });
    expect(parseTrainingPolicies({})).toEqual({});
  });
});

describe("recommendedModel", () => {
  it("takes the first pick the catalog lists with tool calls", () => {
    expect(recommendedModel("google", [model("gemini-flash-lite-latest"), model("other")])).toBe("gemini-flash-lite-latest");
    expect(recommendedModel("openai", [model("gpt-6-luna", false)])).toBeUndefined();
    expect(recommendedModel("nobody", [model("x")])).toBeUndefined();
  });
});

describe("ensureAiRecommendations", () => {
  let dataDir: string;
  beforeEach(() => { dataDir = mkdtempSync(path.join(tmpdir(), "albarque-recs-")); resetAiRecommendations(); vi.spyOn(console, "info").mockImplementation(() => undefined); });
  afterEach(() => { rmSync(dataDir, { recursive: true, force: true }); resetAiRecommendations(); vi.restoreAllMocks(); });

  it("downloads the list, puts its picks ahead of the built-in ones and saves a copy", async () => {
    const fetchImpl = vi.fn(async () => answer({ providers: { openai: ["gpt-new"] } }));
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => START })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(RECOMMENDATIONS_URL, expect.anything());
    expect(recommendedModel("openai", [model("gpt-6-luna"), model("gpt-new")])).toBe("gpt-new");
    // A pick the catalog doesn't have yet falls back to the built-in one.
    expect(recommendedModel("openai", [model("gpt-6-luna")])).toBe("gpt-6-luna");
    expect(JSON.parse(readFileSync(path.join(dataDir, "ai-recommendations.json"), "utf8")).providers).toEqual({ openai: ["gpt-new"] });
    // Fresh for a day.
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => START + REFRESH_INTERVAL_MS - 1 })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("lets the downloaded list change a provider's training policy", async () => {
    const fetchImpl = vi.fn(async () => answer({ providers: { openai: ["gpt-6-luna"] }, training: { openai: { policy: "ask" }, deepseek: { policy: "none" } } }));
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => START })).toBe(true);
    expect(trainingPolicy("openai")).toEqual({ policy: "ask" });
    expect(trainingPolicy("deepseek")).toEqual({ policy: "none" });
    expect(trainingPolicy("anthropic").policy).toBe("none");
    resetAiRecommendations();
    // The saved copy keeps them too.
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => START + 1 })).toBe(false);
    expect(trainingPolicy("deepseek")).toEqual({ policy: "none" });
  });

  it("uses the saved copy at start and keeps it when the download fails, retrying after an hour", async () => {
    writeFileSync(path.join(dataDir, "ai-recommendations.json"), JSON.stringify({ fetchedAt: new Date(0).toISOString(), providers: { openai: ["gpt-saved"] } }));
    const fetchImpl = vi.fn(async () => answer({}, 500));
    const now = REFRESH_INTERVAL_MS * 2;
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => now })).toBe(false);
    expect(recommendedModel("openai", [model("gpt-saved"), model("gpt-6-luna")])).toBe("gpt-saved");
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: true, now: () => now + RETRY_AFTER_MS - 1 })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does nothing outside the desktop app", async () => {
    const fetchImpl = vi.fn();
    expect(await ensureAiRecommendations({ dataDir, fetchImpl, enabled: false })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
