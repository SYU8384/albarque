import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The Today projection host is loaded on demand. If the app layout or anything it reaches
 * imported it statically, its code would join the bundle every route downloads and push the
 * routes over their size budget (`scripts/check-route-budgets.mjs`).
 */
const root = resolve(__dirname, "../../..");
const fromRoot = (file: string) => readFileSync(resolve(root, file), "utf8");

// A static import is `import ... from "<host>"`; a type-only import is erased and costs nothing.
const staticHostImport = /^import\s+(?!type\b)[^;]*from\s+["'][^"']*today-projection-host["']/m;

describe("Today projection host stays out of the shared bundle", () => {
  for (const file of [
    "src/app/[locale]/(app)/layout.tsx",
    "src/components/chrome/AppShell.tsx",
    "src/components/manager-workspace/PrimarySurfaceHost.tsx",
    "src/components/product-guide/guide-workspace.tsx",
    "src/components/today/today-projection-context.ts",
    "src/components/today/today-projection-provider.tsx",
  ]) {
    it(`${file} does not import it statically`, () => {
      expect(fromRoot(file)).not.toMatch(staticHostImport);
    });
  }

  it("the provider loads it with a dynamic import", () => {
    expect(fromRoot("src/components/today/today-projection-provider.tsx")).toMatch(/import\(\s*["']\.\/today-projection-host["']\s*\)/);
  });

  it("the check itself recognises a static import and ignores a type import", () => {
    expect('import { X } from "./today-projection-host";').toMatch(staticHostImport);
    expect('import type { X } from "./today-projection-host";').not.toMatch(staticHostImport);
  });
});
