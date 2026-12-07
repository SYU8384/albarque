// @vitest-environment node
import { describe, expect, it } from "vitest";
import { redactSensitiveTokens } from "./secret-redaction";

describe("redactSensitiveTokens", () => {
  it("redacts API keys, bearer tokens, private keys, and URL credentials", () => {
    const sample = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      "GH=ghp_1234567890abcdefghijklmnopqrstuv",
      "AWS=AKIAIOSFODNN7EXAMPLE",
      "DB=https://admin:supersecretpass@db.example.com/prod",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const redacted = redactSensitiveTokens(sample);
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(redacted).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
    expect(redacted).not.toContain("1234567890abcdefghijklmnopqrstuv");
    expect(redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(redacted).not.toContain("supersecretpass");
    expect(redacted).not.toContain("MIIEowIBAAKCAQEA");
    expect(redacted).toContain("[REDACTED_API_KEY]");
    expect(redacted).toContain("[REDACTED_GITHUB_TOKEN]");
    expect(redacted).toContain("[REDACTED_AWS_KEY]");
    expect(redacted).toContain("https://[REDACTED]@db.example.com/prod");
    expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
  });

  it("preserves ordinary email text, dates, and UUIDs", () => {
    const text = "Meeting on 2026-11-16 at 14:00 JST. Ref: 11111111-1111-4111-8111-111111111111. Contact alice@hollin.jp.";
    expect(redactSensitiveTokens(text)).toBe(text);
  });
});
