import { describe, expect, it } from "vitest";
import { internalRedirectPath } from "./internal-redirect";

describe("internalRedirectPath", () => {
  it.each(["/", "/inbox", "/install/android?from=login", "/%5Csafe-path"])(
    "preserves an internal path %s",
    value => {
      expect(internalRedirectPath(value)).toBe(value);
    }
  );

  it.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example",
    "/\\\\evil.example",
    "\\evil.example",
    "javascript:alert(1)",
    "/safe\r\nLocation: https://evil.example/"
  ])("rejects an external or ambiguous redirect %s", value => {
    expect(internalRedirectPath(value)).toBeNull();
  });

  it("rejects missing values", () => {
    expect(internalRedirectPath(null)).toBeNull();
    expect(internalRedirectPath(undefined)).toBeNull();
    expect(internalRedirectPath("")).toBeNull();
  });
});
