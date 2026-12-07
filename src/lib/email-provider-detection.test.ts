import { describe, expect, it } from "vitest";
import { detectProviderFromEmail, isInfluencerOrWorkEmail } from "./email-provider-detection";

describe("detectProviderFromEmail", () => {
  it("detects gmail from gmail.com", () => {
    expect(detectProviderFromEmail("creator@gmail.com")).toBe("gmail");
  });

  it("detects gmail from googlemail.com", () => {
    expect(detectProviderFromEmail("user@googlemail.com")).toBe("gmail");
  });

  it("detects outlook from outlook.com", () => {
    expect(detectProviderFromEmail("creator@outlook.com")).toBe("outlook");
  });

  it("detects outlook from hotmail.com", () => {
    expect(detectProviderFromEmail("user@hotmail.com")).toBe("outlook");
  });

  it("detects outlook from live.com", () => {
    expect(detectProviderFromEmail("user@live.com")).toBe("outlook");
  });

  it("is case-insensitive", () => {
    expect(detectProviderFromEmail("Creator@GMAIL.COM")).toBe("gmail");
  });

  it("returns null for unknown domains", () => {
    expect(detectProviderFromEmail("user@customdomain.com")).toBeNull();
  });

  it("returns null for empty or null input", () => {
    expect(detectProviderFromEmail("")).toBeNull();
    expect(detectProviderFromEmail(null)).toBeNull();
    expect(detectProviderFromEmail(undefined)).toBeNull();
  });

  it("handles emails with multiple @ signs by using the last one", () => {
    expect(detectProviderFromEmail('"weird@name"@gmail.com')).toBe("gmail");
  });
});

describe("isInfluencerOrWorkEmail", () => {
  it("returns true for a typical work email", () => {
    expect(isInfluencerOrWorkEmail("creator@brand.com")).toBe(true);
  });

  it("returns true for gmail (common for influencers)", () => {
    expect(isInfluencerOrWorkEmail("creator@gmail.com")).toBe(true);
  });

  it("returns false for personal. prefixed emails", () => {
    expect(isInfluencerOrWorkEmail("personal.me@gmail.com")).toBe(false);
  });

  it("returns false for my. prefixed emails", () => {
    expect(isInfluencerOrWorkEmail("my.email@gmail.com")).toBe(false);
  });

  it("returns false for empty or null input", () => {
    expect(isInfluencerOrWorkEmail("")).toBe(false);
    expect(isInfluencerOrWorkEmail(null)).toBe(false);
    expect(isInfluencerOrWorkEmail(undefined)).toBe(false);
  });
});
