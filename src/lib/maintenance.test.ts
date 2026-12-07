import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMaintenanceResponse } from "./maintenance";

afterEach(() => vi.unstubAllEnvs());

describe("buildMaintenanceResponse", () => {
  it("blocks every request that could change data while maintenance mode is on", async () => {
    vi.stubEnv("ALBARQUE_MAINTENANCE_MODE", "true");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = buildMaintenanceResponse({ method });
      expect(response?.status).toBe(503);
      expect(response?.headers.get("Retry-After")).toBe("900");
      await expect(response?.json()).resolves.toEqual({ error: "Scheduled maintenance is in progress. Please retry shortly." });
    }
  });

  it("keeps reads available, and does nothing when the mode is off", () => {
    vi.stubEnv("ALBARQUE_MAINTENANCE_MODE", "true");
    for (const method of ["GET", "HEAD", "OPTIONS"]) expect(buildMaintenanceResponse({ method })).toBeUndefined();
    vi.stubEnv("ALBARQUE_MAINTENANCE_MODE", "false");
    expect(buildMaintenanceResponse({ method: "POST" })).toBeUndefined();
  });
});

/**
 * API routes bypass the middleware, so maintenance mode is applied by `withRouteAuth` and by each
 * other route that changes data. A new route that does neither would keep accepting writes during a
 * cutover, so this fails until it calls `buildMaintenanceResponse` or is listed with a reason.
 */
const exempt = new Map<string, string>([
  ["api/cron/", "scheduled work authenticated by a secret; the database freeze stops it during a cutover"],
  ["api/internal/", "host workers authenticated by a secret; the database freeze stops them during a cutover"],
]);

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routes(path);
    return name === "route.ts" ? [path] : [];
  });
}

describe("routes that change data", () => {
  it("check maintenance mode, directly or through withRouteAuth", () => {
    const root = join(process.cwd(), "src/app");
    const unguarded = routes(join(root, "api"))
      .map(path => path.slice(root.length + 1).replaceAll("\\", "/"))
      .filter(path => ![...exempt.keys()].some(prefix => path.startsWith(prefix)))
      .filter(path => {
        const source = readFileSync(join(root, path), "utf8");
        const mutates = /export\s+(?:async\s+function|const)\s+(?:POST|PUT|PATCH|DELETE)\b/.test(source);
        const reExport = /export\s*\{[^}]*\}\s*from\s*["']@\/app\/api\//.test(source);
        return mutates && !reExport && !/withRouteAuth|buildMaintenanceResponse/.test(source);
      });
    expect(unguarded).toEqual([]);
  });
});
