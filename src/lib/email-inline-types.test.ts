import { describe, expect, it } from "vitest";
import { isInlineImageType, isInlineViewableType } from "./email-inline-types";

describe("inline attachment types", () => {
  it("only opens raster images and PDF inline", () => {
    expect(isInlineImageType("image/PNG; name=a.png")).toBe(true);
    expect(isInlineImageType("image/svg+xml")).toBe(false);
    expect(isInlineViewableType("application/pdf")).toBe(true);
    expect(isInlineViewableType("text/html")).toBe(false);
    expect(isInlineViewableType(null)).toBe(false);
  });
});
