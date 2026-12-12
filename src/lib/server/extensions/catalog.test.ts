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

  it("offers every bundled extension, Diary included, in a stable release", async () => {
    for (const ids of [await catalogIds("0.1.11", "production"), await catalogIds("0.1.11-dev.42", "production"), await catalogIds("0.1.11", "development")]) {
      expect(ids).toEqual(expect.arrayContaining(["org.albarque.nutrition", "org.albarque.expenses", "org.albarque.diary"]));
    }
  });
});
