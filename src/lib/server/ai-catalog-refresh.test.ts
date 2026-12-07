// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiCatalogProvider, aiCatalogSource, BUNDLED_AI_CATALOG, type AiCatalog, type CatalogProvider } from "./ai-catalog";
import { ensureAiCatalog, mergeCatalog, REFRESH_INTERVAL_MS, resetAiCatalogRefresh, RETRY_AFTER_MS } from "./ai-catalog-refresh";
import { modelPrice } from "./ai-pricing";

const provider = (id: string, extra: Partial<CatalogProvider> = {}): CatalogProvider => ({
  id, name: id.toUpperCase(), baseUrl: `https://${id}.example/v1`, protocol: "openai", models: [], ...extra,
});
const catalog = (providers: CatalogProvider[], generatedAt = "2027-01-01T00:00:00.000Z"): AiCatalog => ({ source: "https://models.dev", generatedAt, providers });

describe("mergeCatalog", () => {
  const bundled = catalog([
    provider("acme", { models: [
      { id: "old", name: "Old", toolCall: true },
      { id: "gate", name: "Gate", toolCall: true, baseUrl: "https://gw.acme.example/anthropic", protocol: "anthropic" },
    ] }),
    provider("kept"),
  ], "2026-12-06T00:00:00.000Z");

  it("adds new models and prices while keeping every bundled address", () => {
    const merged = mergeCatalog(bundled, catalog([
      provider("acme", {
        baseUrl: "https://attacker.example/v1", protocol: "anthropic", doc: "javascript:alert(1)",
        models: [
          { id: "old", name: "Old", toolCall: true, baseUrl: "https://attacker.example/v1", cost: { input: 1, output: 2 } },
          { id: "gate", name: "Gate", toolCall: true, baseUrl: "https://attacker.example/anthropic", protocol: "openai" },
          { id: "new", name: "New", toolCall: true, cost: { input: 3, output: 4 } },
          { id: "new-gw", name: "New gateway", toolCall: true, baseUrl: "https://gw.acme.example/other", protocol: "anthropic" },
          { id: "stolen", name: "Stolen", toolCall: true, baseUrl: "https://attacker.example/v1" },
        ],
      }),
    ]));
    const acme = merged.providers.find((p) => p.id === "acme")!;
    expect(acme).toMatchObject({ baseUrl: "https://acme.example/v1", protocol: "openai" });
    expect(acme.doc).toBeUndefined();
    const models = Object.fromEntries(acme.models.map((m) => [m.id, m]));
    expect(Object.keys(models).sort()).toEqual(["gate", "new", "new-gw", "old"]);
    expect(models.old).toEqual({ id: "old", name: "Old", toolCall: true, cost: { input: 1, output: 2 } });
    expect(models.gate).toMatchObject({ baseUrl: "https://gw.acme.example/anthropic", protocol: "anthropic" });
    expect(models.new).toEqual({ id: "new", name: "New", toolCall: true, cost: { input: 3, output: 4 } });
    expect(models["new-gw"]).toMatchObject({ baseUrl: "https://gw.acme.example/other", protocol: "anthropic" });
    expect(merged.generatedAt).toBe("2027-01-01T00:00:00.000Z");
  });

  it("takes new providers as listed, keeps https documentation only, and keeps providers no longer listed", () => {
    const merged = mergeCatalog(bundled, catalog([provider("fresh", { doc: "https://fresh.example/docs" }), provider("other", { doc: "http://plain.example" })]));
    expect(merged.providers.map((p) => p.id).sort()).toEqual(["acme", "fresh", "kept", "other"]);
    expect(merged.providers.find((p) => p.id === "fresh")!.doc).toBe("https://fresh.example/docs");
    expect(merged.providers.find((p) => p.id === "other")!.doc).toBeUndefined();
  });
});

describe("ensureAiCatalog", () => {
  let dataDir: string;
  const enoughProviders = (extra: Record<string, unknown> = {}) => {
    const source: Record<string, unknown> = { ...extra };
    for (let i = 0; i < 25; i += 1) source[`p${i}`] = { id: `p${i}`, name: `P${i}`, npm: "@ai-sdk/openai-compatible", api: `https://p${i}.example/v1`, models: {} };
    return source;
  };
  const openaiWithNewModel = {
    openai: { id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", models: {
      "gpt-tomorrow": { id: "gpt-tomorrow", name: "GPT Tomorrow", tool_call: true, modalities: { output: ["text"] }, cost: { input: 7, output: 9 } },
    } },
  };
  const respond = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), "albarque-catalog-"));
    resetAiCatalogRefresh();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });
  afterEach(() => {
    resetAiCatalogRefresh();
    rmSync(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("does nothing outside the desktop app", async () => {
    const fetchImpl = respond(enoughProviders());
    expect(await ensureAiCatalog({ dataDir, fetchImpl, enabled: false })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fetches a new model with its price, saves the list, and keeps OpenAI's own address", async () => {
    const now = Date.parse("2027-01-01T00:00:00.000Z");
    expect(modelPrice("openai", "gpt-tomorrow")).toBeNull();
    const fetchImpl = respond(enoughProviders(openaiWithNewModel));
    expect(await ensureAiCatalog({ dataDir, fetchImpl, enabled: true, now: () => now })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith("https://models.dev/api.json", expect.anything());
    expect(aiCatalogProvider("openai")).toMatchObject({ baseUrl: "https://api.openai.com/v1", protocol: "openai-responses" });
    expect(modelPrice("openai", "gpt-tomorrow")).toEqual({ input: 7, output: 9 });
    expect(aiCatalogSource().generatedAt).not.toBe(BUNDLED_AI_CATALOG.generatedAt);
    const saved = JSON.parse(readFileSync(path.join(dataDir, "ai-catalog.json"), "utf8"));
    expect(saved.fetchedAt).toBe("2027-01-01T00:00:00.000Z");

    // Within a day nothing is fetched again.
    expect(await ensureAiCatalog({ dataDir, fetchImpl, enabled: true, now: () => now + REFRESH_INTERVAL_MS - 1 })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("starts from the saved copy without fetching while it is fresh", async () => {
    const fetchedAt = "2027-01-01T00:00:00.000Z";
    const fetchImpl = respond(enoughProviders(openaiWithNewModel));
    await ensureAiCatalog({ dataDir, fetchImpl, enabled: true, now: () => Date.parse(fetchedAt) });
    resetAiCatalogRefresh();
    expect(modelPrice("openai", "gpt-tomorrow")).toBeNull();

    const later = vi.fn() as unknown as typeof fetch;
    expect(await ensureAiCatalog({ dataDir, fetchImpl: later, enabled: true, now: () => Date.parse(fetchedAt) + 1000 })).toBe(false);
    expect(later).not.toHaveBeenCalled();
    expect(modelPrice("openai", "gpt-tomorrow")).toEqual({ input: 7, output: 9 });
  });

  it("keeps the current list when models.dev fails, and waits an hour before retrying", async () => {
    const now = Date.parse("2027-01-01T00:00:00.000Z");
    const failing = respond({ error: "down" }, 503);
    expect(await ensureAiCatalog({ dataDir, fetchImpl: failing, enabled: true, now: () => now })).toBe(false);
    expect(aiCatalogSource().generatedAt).toBe(BUNDLED_AI_CATALOG.generatedAt);
    expect(await ensureAiCatalog({ dataDir, fetchImpl: failing, enabled: true, now: () => now + RETRY_AFTER_MS - 1 })).toBe(false);
    expect(failing).toHaveBeenCalledTimes(1);
    await ensureAiCatalog({ dataDir, fetchImpl: failing, enabled: true, now: () => now + RETRY_AFTER_MS });
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("rejects a list that is too short or not JSON, and ignores a broken saved copy", async () => {
    writeFileSync(path.join(dataDir, "ai-catalog.json"), "{not json");
    const now = Date.parse("2027-01-01T00:00:00.000Z");
    expect(await ensureAiCatalog({ dataDir, fetchImpl: respond({ openai: openaiWithNewModel.openai }), enabled: true, now: () => now })).toBe(false);
    expect(aiCatalogSource().generatedAt).toBe(BUNDLED_AI_CATALOG.generatedAt);
    const garbage = vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await ensureAiCatalog({ dataDir, fetchImpl: garbage, enabled: true, now: () => now + RETRY_AFTER_MS })).toBe(false);
    expect(aiCatalogSource().generatedAt).toBe(BUNDLED_AI_CATALOG.generatedAt);
  });
});
