import { afterEach, describe, expect, it, vi } from "vitest";

describe("extension catalog", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function catalogIds(version: string, nodeEnv: string) {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", version);
    vi.stubEnv("NODE_ENV", nodeEnv);
    const { extensionCatalog } = await import("./catalog");
    return [...extensionCatalog().keys()];
  }

  it("tells a stable release from other builds", async () => {
    const { isStableBuild } = await import("./catalog");
    expect(isStableBuild("0.1.6", "production")).toBe(true);
    expect(isStableBuild("0.1.7-dev.42", "production")).toBe(false);
    expect(isStableBuild("0.2.0-beta.1", "production")).toBe(false);
    expect(isStableBuild("0.1.7-test.3", "production")).toBe(false);
    expect(isStableBuild("0.1.6", "development")).toBe(false);
    expect(isStableBuild(undefined, "production")).toBe(false);
  });

  it("leaves Diary out of a stable release and offers it everywhere else", async () => {
    expect(await catalogIds("0.1.6", "production")).not.toContain("org.albarque.diary");
    expect(await catalogIds("0.1.6", "production")).toContain("org.albarque.nutrition");
    expect(await catalogIds("0.1.7-dev.42", "production")).toContain("org.albarque.diary");
    expect(await catalogIds("0.1.6", "development")).toContain("org.albarque.diary");
  });
});
