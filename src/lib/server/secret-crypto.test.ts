import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, maskSecret } from "./secret-crypto";

const env = {
  ALBARQUE_ENCRYPTION_KEY: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")
};

describe("SMTP secret crypto", () => {
  it("round trips encrypted secrets", () => {
    const encrypted = encryptSecret("app-password", env);

    expect(encrypted).not.toContain("app-password");
    expect(decryptSecret(encrypted, env)).toBe("app-password");
  });

  it("rejects tampered ciphertext", () => {
    const encrypted = encryptSecret("app-password", env);
    const tampered = `${encrypted.slice(0, -2)}aa`;

    expect(() => decryptSecret(tampered, env)).toThrow();
  });

  it("masks stored usernames for API responses", () => {
    expect(maskSecret("creator@gmail.com")).toBe("cr****om");
  });
});
