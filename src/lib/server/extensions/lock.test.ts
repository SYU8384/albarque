// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
const saved = vi.hoisted(() => ({ locks: [] as unknown[] }));
vi.mock("./store", async (original) => ({
  ...(await original<typeof import("./store")>()),
  saveLock: vi.fn(async (_user: string, _id: string, lock: unknown) => { saved.locks.push(lock); }),
}));
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import { validateManifest } from "@/lib/extensions/manifest";
import { isUnlocked, lockCookieName, newLock, recoveryCode, tokenOpens, tryLock, unlockToken, waitAfter } from "./lock";
import type { ExtensionInstall } from "./store";
import { importPickedPhotos } from "./google-photos-import";
import { durationMs, GooglePhotosError, listPickedPhotos, downloadPickedPhoto } from "@/lib/server/google-photos";

const USER = "user-1";
const ID = diaryExtension.id;

beforeEach(() => {
  saved.locks = [];
  process.env.ALBARQUE_ENCRYPTION_KEY = "test-key-for-lock-tokens";
});

const install = (lock?: ExtensionInstall["settings"]["lock"]): ExtensionInstall => ({
  extensionId: ID, version: "0.2.0", schemaVersion: 1, enabled: true, pinned: false, pinOrder: 0, grantedPermissions: [], installedAt: "", settings: lock ? { lock } : {},
});
const request = (cookie?: string) => ({ cookies: { get: (name: string) => (cookie && name === lockCookieName(ID) ? { name, value: cookie } : undefined) } }) as never;

describe("Diary lock", () => {
  it("hashes the PIN and the recovery code, and never keeps either in the clear", async () => {
    const { lock, recoveryCode: code } = await newLock("2468");
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(JSON.stringify(lock)).not.toContain("2468");
    expect(JSON.stringify(lock)).not.toContain(code.replace(/-/g, ""));
    expect(lock).toMatchObject({ minutes: 15, epoch: 1, failures: 0 });
    expect(recoveryCode()).not.toBe(code);
  });

  it("opens only with the right PIN or recovery code, typed any way", async () => {
    const { lock, recoveryCode: code } = await newLock("2468");
    expect(await tryLock(USER, ID, lock, { pin: "2468" })).toMatchObject({ ok: true });
    expect(await tryLock(USER, ID, lock, { pin: "1357" })).toMatchObject({ ok: false, reason: "wrong" });
    expect(await tryLock(USER, ID, lock, { code: code.toLowerCase().replace(/-/g, " ") })).toMatchObject({ ok: true });
    expect(await tryLock(USER, ID, lock, { pin: "24" })).toMatchObject({ ok: false });
  });

  it("makes each wrong try after five wait longer, up to 15 minutes, and refuses while waiting", async () => {
    expect([4, 5, 6, 7, 20].map(waitAfter)).toEqual([0, 30_000, 60_000, 120_000, 15 * 60_000]);
    const { lock } = await newLock("2468");
    const now = Date.parse("2026-12-10T12:00:00Z");
    const result = await tryLock(USER, ID, { ...lock, failures: 4 }, { pin: "0000" }, now);
    expect(result).toMatchObject({ ok: false, reason: "wait", retryAt: "2026-12-10T12:00:30.000Z" });
    const blocked = saved.locks.at(-1) as typeof lock;
    expect(await tryLock(USER, ID, blocked, { pin: "2468" }, now + 10_000)).toMatchObject({ ok: false, reason: "wait" });
    expect(await tryLock(USER, ID, blocked, { pin: "2468" }, now + 31_000)).toMatchObject({ ok: true, lock: { failures: 0 } });
  });

  it("opens the pages only with a signed, unexpired token from the current lock", async () => {
    const { lock } = await newLock("2468");
    const now = Date.now();
    const token = unlockToken(USER, ID, lock, now).value;
    expect(isUnlocked(request(token), USER, install(lock), now)).toBe(true);
    expect(isUnlocked(request(), USER, install(lock), now)).toBe(false);
    expect(isUnlocked(request(), USER, install(), now)).toBe(true);
    expect(tokenOpens(token, USER, ID, lock, now + 16 * 60_000)).toBe(false);
    expect(tokenOpens(token, "someone-else", ID, lock, now)).toBe(false);
    expect(tokenOpens(token.replace(/.$/, (c) => (c === "A" ? "B" : "A")), USER, ID, lock, now)).toBe(false);
    const changed = (await newLock("1357", lock)).lock;
    expect(changed.epoch).toBe(2);
    expect(tokenOpens(token, USER, ID, changed, now)).toBe(false);
  });

  it("is offered in the Diary's privacy view", () => {
    expect(() => validateManifest(diaryExtension)).not.toThrow();
    expect(diaryExtension.views.find((v) => v.id === "alba")?.blocks.map((b) => b.type)).toContain("lockSettings");
  });
});

describe("Google Photos picker", () => {
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("reads Google's durations", () => {
    expect(durationMs("5s", 1)).toBe(5000);
    expect(durationMs("1.5s", 1)).toBe(1500);
    expect(durationMs(undefined, 7)).toBe(7);
  });

  it("lists picked photos across pages and leaves videos out", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ mediaItems: [
        { id: "a", type: "PHOTO", createTime: "2026-12-09T10:00:00Z", mediaFile: { baseUrl: "https://lh3.googleusercontent.com/a", mimeType: "image/jpeg" } },
        { id: "v", type: "VIDEO", mediaFile: { baseUrl: "https://lh3.googleusercontent.com/v", mimeType: "video/mp4" } },
      ], nextPageToken: "next" }))
      .mockResolvedValueOnce(response({ mediaItems: [{ id: "b", type: "PHOTO", mediaFile: { baseUrl: "https://lh3.googleusercontent.com/b", mimeType: "image/png" } }] }));
    const result = await listPickedPhotos("token", "session", fetchImpl as never);
    expect(result.photos.map((p) => p.id)).toEqual(["a", "b"]);
    expect(result.skipped).toBe(1);
    expect(String(fetchImpl.mock.calls[1][0])).toContain("pageToken=next");
    expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe("Bearer token");
  });

  it("downloads only from Google's photo hosts, sized down", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    await downloadPickedPhoto("token", { id: "a", baseUrl: "https://lh3.googleusercontent.com/a", mimeType: "image/jpeg", createTime: null }, fetchImpl as never);
    expect(fetchImpl).toHaveBeenCalledWith("https://lh3.googleusercontent.com/a=w2048-h2048", { headers: { authorization: "Bearer token" } });
    await expect(downloadPickedPhoto("token", { id: "x", baseUrl: "https://evil.example.com/x", mimeType: "", createTime: null }, fetchImpl as never)).rejects.toBeInstanceOf(GooglePhotosError);
  });

  it("copies up to the entry's room, counts what it couldn't add, and stops when Google asks to sign in again", async () => {
    const photo = (id: string) => ({ id, baseUrl: `https://lh3.googleusercontent.com/${id}`, mimeType: "image/jpeg", createTime: null });
    const deps = {
      list: vi.fn(async () => ({ photos: ["a", "b", "c", "d"].map(photo), skipped: 1 })),
      download: vi.fn(async (_t: string, p: { id: string }) => { if (p.id === "b") throw new Error("not an image"); return new Uint8Array([p.id.charCodeAt(0)]); }),
      save: vi.fn(async (_u: string, _m: unknown, bytes: Uint8Array) => ({ id: `m_${bytes[0]}` })),
    };
    const result = await importPickedPhotos(USER, diaryExtension, "token", "session", 3, deps);
    expect(result).toEqual({ media: [{ id: "m_97", takenAt: null }, { id: "m_99", takenAt: null }], skipped: 2, failed: 1 });
    deps.download.mockRejectedValueOnce(new GooglePhotosError("reauth"));
    await expect(importPickedPhotos(USER, diaryExtension, "token", "session", 3, deps)).rejects.toMatchObject({ code: "reauth" });
  });
});

describe("Google Photos sign-in state", () => {
  it("carries the page to return to, and only an extension page", async () => {
    const { createGoogleOAuthState, verifyGmailOAuthState } = await import("@/lib/server/gmail-oauth");
    const env = { ALBARQUE_ENCRYPTION_KEY: "test-key-for-lock-tokens" } as never;
    expect(verifyGmailOAuthState(createGoogleOAuthState(USER, "photos", env, false, "/extensions/diary"), env)).toMatchObject({ purpose: "photos", returnTo: "/extensions/diary" });
    expect(verifyGmailOAuthState(createGoogleOAuthState(USER, "photos", env, false, "https://evil.example.com"), env).returnTo).toBeUndefined();
  });
});
