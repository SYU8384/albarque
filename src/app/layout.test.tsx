import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * RootLayout's <html> tag must carry the suppressHydrationWarning React prop
 * so that attributes added by the inline <ThemeInitScript /> (data-theme) and
 * by browser extensions (e.g. Trancy's trancy-version) do not produce
 * hydration mismatch warnings.
 *
 * React's suppressHydrationWarning is a React-only prop — it is stripped from
 * the rendered DOM, so renderToStaticMarkup cannot observe it. We assert on
 * the source file directly, which is the contract that matters.
 */
describe("RootLayout", () => {
  const source = readFileSync(resolve(__dirname, "layout.tsx"), "utf8");

  it("declares suppressHydrationWarning on the <html> element", () => {
    // Look for the opening <html ...> tag and assert the prop is present.
    // Matches: <html lang={locale} suppressHydrationWarning>
    expect(source).toMatch(/<html\s+lang=\{locale\}\s+suppressHydrationWarning>/);
  });

  it("does not regress the inline <ThemeInitScript /> that mutates <html> before paint", () => {
    // The hydration-warning flag is only useful if something actually mutates
    // <html> pre-hydration. This assertion guards against someone removing
    // the script and leaving the suppressHydrationWarning flag stale.
    expect(source).toMatch(/<ThemeInitScript\s*\/>/);
  });

  it("marks Android's natively inset viewport before shared chrome paints", () => {
    expect(source).toMatch(/<NativeShellInitScript\s*\/>/);
    const nativeShellSource = readFileSync(resolve(__dirname, "../lib/native-shell-init-script.tsx"), "utf8");
    expect(nativeShellSource).toContain("AlbarqueAndroid/");
    expect(nativeShellSource).toContain("data-native-insets");
    expect(nativeShellSource).toContain("root-padded");
  });
});
