import { describe, expect, it } from "vitest";
import {
  buildAgentEmail,
  extractRouteKeyFromAddress,
  findRouteKey,
  generateRouteKey,
  parseReferencesHeader
} from "./email-routing";

describe("email routing", () => {
  it("generates stable route-key formatted agent addresses", () => {
    const routeKey = generateRouteKey();

    expect(routeKey).toMatch(/^rte_[a-f0-9]{24}$/);
    expect(buildAgentEmail(routeKey, "albarque.com")).toBe(`om-${routeKey}@albarque.com`);
  });

  it("extracts route keys from exact Albarque recipients", () => {
    const routeKey = "rte_0123456789abcdef01234567";

    expect(extractRouteKeyFromAddress(`Manager <om-${routeKey}@albarque.com>`, "albarque.com")).toBe(routeKey);
    expect(extractRouteKeyFromAddress(`om-${routeKey}@example.com`, "albarque.com")).toBeUndefined();
    expect(extractRouteKeyFromAddress("om-usr_abc123@albarque.com", "albarque.com")).toBeUndefined();
  });

  it("finds route keys across delivered recipients", () => {
    const routeKey = "rte_0123456789abcdef01234567";

    expect(findRouteKey(["creator@gmail.com", `om-${routeKey}@albarque.com`], "albarque.com")).toBe(routeKey);
  });

  it("parses references headers into message ids", () => {
    expect(parseReferencesHeader("<first@example> <second@example>")).toEqual(["<first@example>", "<second@example>"]);
    expect(parseReferencesHeader()).toEqual([]);
  });
});
