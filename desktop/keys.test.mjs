// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keyProtection, KEYS_FILE, loadMasterKey } from "./keys.mjs";

const folders = [];
async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "albarque-keys-"));
  folders.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A stand-in for the keychain: reversible, but tied to one "machine". */
function keychain(machine = "a", { available = true, backend = "gnome_libsecret" } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from(`${machine}|${text}`),
    decryptString: (buffer) => {
      const [owner, text] = buffer.toString().split("|");
      if (owner !== machine) throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
      return text;
    }
  };
}

describe("loadMasterKey", () => {
  it("creates a 32-byte key on first launch and stores it only in encrypted form", async () => {
    const dir = await tempDir();
    const first = await loadMasterKey(dir, keychain(), { platform: "win32" });
    expect(first.status).toBe("created");
    expect(first.protection).toBe("os");
    expect(Buffer.from(first.key, "base64")).toHaveLength(32);
    const file = await readFile(path.join(dir, KEYS_FILE), "utf8");
    expect(file).not.toContain(first.key);
    expect(JSON.parse(file)).toMatchObject({ version: 1, encrypted: true });
  });

  it("loads the same key on the next launch", async () => {
    const dir = await tempDir();
    const first = await loadMasterKey(dir, keychain(), { platform: "darwin" });
    const second = await loadMasterKey(dir, keychain(), { platform: "darwin" });
    expect(second).toEqual({ key: first.key, protection: "os", status: "loaded" });
  });

  it("makes a new key and sets the old file aside when the keychain cannot read it", async () => {
    const dir = await tempDir();
    const first = await loadMasterKey(dir, keychain("old-machine"), { platform: "win32" });
    const moved = await loadMasterKey(dir, keychain("new-machine"), { platform: "win32", now: () => new Date("2026-12-06T10:00:00Z") });
    expect(moved.status).toBe("replaced");
    expect(moved.key).not.toBe(first.key);
    expect(moved.setAside).toBe("keys.unreadable-2026-12-06T10-00-00-000Z.json");
    expect((await readdir(dir)).sort()).toEqual([KEYS_FILE, moved.setAside].sort());
    // The set-aside file still opens on the original machine.
    const old = JSON.parse(await readFile(path.join(dir, moved.setAside), "utf8"));
    expect(keychain("old-machine").decryptString(Buffer.from(old.key, "base64"))).toBe(first.key);
  });

  it("preserves an unreadable legacy Linux key after a keyring change", async () => {
    const dir = await tempDir();
    const key = await loadMasterKey(dir, keychain("original", { backend: "basic_text" }), { platform: "linux" });
    const file = path.join(dir, KEYS_FILE);
    const legacy = JSON.parse(await readFile(file, "utf8"));
    delete legacy.protection;
    const original = JSON.stringify(legacy);
    await writeFile(file, original);
    await expect(loadMasterKey(dir, keychain("different"), { platform: "linux" })).rejects.toThrow("original system keychain");
    expect(await readFile(file, "utf8")).toBe(original);
    expect((await loadMasterKey(dir, keychain("original"), { platform: "linux" })).key).toBe(key.key);
  });

  it("treats a damaged file like an unreadable one", async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, KEYS_FILE), "{not json");
    const result = await loadMasterKey(dir, keychain(), { platform: "win32" });
    expect(result.status).toBe("replaced");
    expect(Buffer.from(result.key, "base64")).toHaveLength(32);
  });

  it("stores the key as plain text, and says so, when no encryption is available", async () => {
    const dir = await tempDir();
    const result = await loadMasterKey(dir, keychain("a", { available: false }), { platform: "linux" });
    expect(result.protection).toBe("none");
    expect(JSON.parse(await readFile(path.join(dir, KEYS_FILE), "utf8"))).toEqual({ version: 1, protection: "none", encrypted: false, key: result.key });
    const again = await loadMasterKey(dir, keychain("a", { available: true }), { platform: "linux" });
    expect(again).toEqual({ key: result.key, protection: "os", status: "loaded" });
    expect(await readFile(path.join(dir, KEYS_FILE),"utf8")).not.toContain(result.key);
  });
});

describe("keyProtection", () => {
  it("calls Linux without a keyring weak", () => {
    expect(keyProtection(keychain("a", { backend: "basic_text" }), "linux")).toBe("weak");
    expect(keyProtection(keychain("a", { backend: "kwallet5" }), "linux")).toBe("os");
    expect(keyProtection(keychain("a", { backend: "basic_text" }), "win32")).toBe("os");
    expect(keyProtection(keychain("a", { available: false }), "darwin")).toBe("none");
  });
});
