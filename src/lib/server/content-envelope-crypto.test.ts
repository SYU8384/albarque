// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  decryptContentField,
  encryptContentField,
  generateUserDataKey,
  unwrapUserDataKey,
  wrapUserDataKey,
} from "./content-envelope-crypto";

const ENV = {
  ALBARQUE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

describe("content-envelope-crypto", () => {
  it("wraps/unwraps per-user DEKs and encrypts/decrypts content fields", () => {
    const rawDek = generateUserDataKey();
    const wrapped = wrapUserDataKey(rawDek, ENV);
    expect(wrapped).not.toContain(rawDek);

    const dek = unwrapUserDataKey(wrapped, ENV);
    const body = "Confidential work contract: salary & schedule details.";
    const ciphertext = encryptContentField(body, dek);
    expect(ciphertext.startsWith("om_enc:v1:")).toBe(true);
    expect(ciphertext).not.toContain("Confidential");

    expect(decryptContentField(ciphertext, dek)).toBe(body);
  });

  it("refuses decryption with a different user's DEK and passes through legacy plaintext", () => {
    const dekA = unwrapUserDataKey(wrapUserDataKey(generateUserDataKey(), ENV), ENV);
    const dekB = unwrapUserDataKey(wrapUserDataKey(generateUserDataKey(), ENV), ENV);
    const ciphertext = encryptContentField("User A secret", dekA);

    expect(() => decryptContentField(ciphertext, dekB)).toThrow();
    expect(decryptContentField("Legacy unencrypted note", dekA)).toBe("Legacy unencrypted note");
  });

  it("rejects a truncated authentication tag", () => {
    const dek = unwrapUserDataKey(wrapUserDataKey(generateUserDataKey(), ENV), ENV);
    const [iv, tag, body] = encryptContentField("User A secret", dek).slice("om_enc:v1:".length).split(":");
    const shortTag = Buffer.from(tag, "base64url").subarray(0, 4).toString("base64url");

    expect(() => decryptContentField(`om_enc:v1:${iv}:${shortTag}:${body}`, dek)).toThrow();
  });
});
