// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptForUser, encryptForUser } from "./user-data-keys";

const ORIGINAL_KEY = process.env.ALBARQUE_ENCRYPTION_KEY;

describe("user-data-keys", () => {
  beforeEach(() => {
    process.env.ALBARQUE_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  });

  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.ALBARQUE_ENCRYPTION_KEY;
    else process.env.ALBARQUE_ENCRYPTION_KEY = ORIGINAL_KEY;
  });

  it("provisions a wrapped DEK, encrypts drafts, and decrypts them for the owner", async () => {
    let savedWrapped: string | null = null;
    const fakeDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: savedWrapped ? { wrapped_dek: savedWrapped } : null,
              error: null,
            }),
            single: async () => ({
              data: savedWrapped ? { wrapped_dek: savedWrapped } : null,
              error: null,
            }),
          }),
        }),
        upsert: async (row: { wrapped_dek: string }) => {
          if (!savedWrapped) savedWrapped = row.wrapped_dek;
          return { error: null };
        },
      }),
    };

    const encrypted = await encryptForUser("user-1", "Confidential draft body", fakeDb);
    expect(encrypted.startsWith("om_enc:v1:")).toBe(true);
    expect(encrypted).not.toContain("Confidential");

    const decrypted = await decryptForUser("user-1", encrypted, fakeDb);
    expect(decrypted).toBe("Confidential draft body");
  });

  it("rejects nonempty writes when the wrapping key is missing", async () => {
    delete process.env.ALBARQUE_ENCRYPTION_KEY;
    const from = vi.fn();
    await expect(encryptForUser("user-1", "Draft", { from } as never)).rejects.toThrow(
      "Encryption key is required for user content.",
    );
    expect(from).not.toHaveBeenCalled();
  });

  it.each(["42P01", "PGRST205"])("rejects writes when the key table is unavailable (%s)", async (code) => {
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: { code } }),
          }),
        }),
      }),
    } as never;
    await expect(encryptForUser("user-1", "Draft", db)).rejects.toThrow(
      "Unable to load user data encryption key.",
    );
  });

  it("rejects writes when the user key cannot be provisioned", async () => {
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
        upsert: async () => ({ error: { code: "PGRST205" } }),
      }),
    } as never;
    await expect(encryptForUser("user-1", "Draft", db)).rejects.toThrow(
      "Unable to provision user data encryption key.",
    );
  });

  it("saves an empty draft body without resolving a key", async () => {
    delete process.env.ALBARQUE_ENCRYPTION_KEY;
    const from = vi.fn();
    await expect(encryptForUser("user-1", "", { from } as never)).resolves.toBe("");
    expect(from).not.toHaveBeenCalled();
  });

  it("passes through legacy plaintext without touching the database", async () => {
    delete process.env.ALBARQUE_ENCRYPTION_KEY;
    const fromSpy = vi.fn();
    const decrypted = await decryptForUser("user-1", "Plaintext draft", { from: fromSpy } as never);
    expect(decrypted).toBe("Plaintext draft");
    expect(fromSpy).not.toHaveBeenCalled();
  });
});
