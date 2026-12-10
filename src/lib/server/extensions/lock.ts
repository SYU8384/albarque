/**
 * The PIN lock on an extension's pages (the Diary's lock). It keeps the pages,
 * records, photos and export behind a PIN for people at an unlocked computer.
 * Alba's background work is not affected: the lock is about who sits at the
 * screen, and "Private from Alba" is the switch for what Alba may read.
 *
 * Unlocking sets an httpOnly cookie that names the lock's epoch and an expiry,
 * signed with the installation's secret. The page touches it while in use, so
 * it closes after the chosen minutes without activity. A new PIN raises the
 * epoch and ends every open session; "Lock now" clears this browser's cookie.
 */
import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { ExtensionError, getInstall, saveLock, type ExtensionInstall, type ExtensionLock } from "./store";
import { openExtension } from "./runtime";

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const LOCK_MINUTES = [1, 5, 15, 60] as const;
export const DEFAULT_LOCK_MINUTES = 15;
const PIN = /^\d{4,12}$/;
const FREE_TRIES = 5;
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const isPin = (value: unknown): value is string => typeof value === "string" && PIN.test(value);

export function lockCookieName(extensionId: string) {
  return `albarque_unlock_${extensionId.replace(/[^a-z0-9]/gi, "_")}`;
}

async function hash(secret: string) {
  const salt = randomBytes(16);
  const key = await scrypt(secret, salt, 32);
  return `s1$${salt.toString("base64")}$${key.toString("base64")}`;
}

async function matches(secret: string, stored: string) {
  const [version, salt, key] = stored.split("$");
  if (version !== "s1" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64");
  const actual = await scrypt(secret, Buffer.from(salt, "base64"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A recovery code like K7QD-M2XP-9RTA-HC4W, shown once when the PIN is set. */
export function recoveryCode() {
  const bytes = randomBytes(16);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}

const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

function signingKey() {
  const key = process.env.ALBARQUE_ENCRYPTION_KEY?.trim();
  if (!key) throw new ExtensionError("unavailable");
  return key;
}

function sign(userId: string, extensionId: string, epoch: number, expires: number) {
  return createHmac("sha256", signingKey()).update(`extension-lock-v1\0${userId}\0${extensionId}\0${epoch}\0${expires}`).digest("base64url");
}

export function unlockToken(userId: string, extensionId: string, lock: Pick<ExtensionLock, "epoch" | "minutes">, now = Date.now()) {
  const expires = now + lock.minutes * 60_000;
  return { value: `${expires}.${lock.epoch}.${sign(userId, extensionId, lock.epoch, expires)}`, expires };
}

export function tokenOpens(token: string | undefined, userId: string, extensionId: string, lock: Pick<ExtensionLock, "epoch">, now = Date.now()) {
  if (!token) return false;
  const [expiresRaw, epochRaw, signature] = token.split(".");
  const expires = Number(expiresRaw), epoch = Number(epochRaw);
  if (!signature || !Number.isFinite(expires) || epoch !== lock.epoch || expires <= now) return false;
  const expected = Buffer.from(sign(userId, extensionId, epoch, expires));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Whether this request may see a locked install's pages. An install without a lock is always open. */
export function isUnlocked(request: Pick<NextRequest, "cookies">, userId: string, install: ExtensionInstall, now = Date.now()) {
  const lock = install.settings.lock;
  return !lock || tokenOpens(request.cookies.get(lockCookieName(install.extensionId))?.value, userId, install.extensionId, lock, now);
}

/** The permission gate plus the lock, for the routes the page calls. Background work uses openExtension. */
export async function openForPage(request: Pick<NextRequest, "cookies">, userId: string, extensionId: string, options: Parameters<typeof openExtension>[2] = {}) {
  const context = await openExtension(userId, extensionId, options);
  if (!isUnlocked(request, userId, context.install)) throw new ExtensionError("locked");
  return context;
}

/** For the routes that work without the gate (export, photos while turned off): only the lock. */
export async function requireUnlocked(request: Pick<NextRequest, "cookies">, userId: string, extensionId: string, db: SupabaseClient = createSupabaseAdmin()) {
  const install = await getInstall(userId, extensionId, db);
  if (install && !isUnlocked(request, userId, install)) throw new ExtensionError("locked");
  return install;
}

export function setUnlockCookie(response: NextResponse, request: NextRequest, userId: string, extensionId: string, lock: ExtensionLock) {
  const token = unlockToken(userId, extensionId, lock);
  // A session cookie, so quitting the app locks it; the token's own expiry ends it after the chosen minutes.
  response.cookies.set(lockCookieName(extensionId), token.value, {
    httpOnly: true, sameSite: "strict", secure: request.nextUrl.protocol === "https:", path: "/",
  });
  return token.expires;
}

export function clearUnlockCookie(response: NextResponse, extensionId: string) {
  response.cookies.set(lockCookieName(extensionId), "", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 0 });
}

/** After 5 wrong tries, each further one waits longer: 30 s, 1, 2, 4 … up to 15 minutes. */
export function waitAfter(failures: number) {
  if (failures < FREE_TRIES) return 0;
  return Math.min(30_000 * 2 ** (failures - FREE_TRIES), 15 * 60_000);
}

export type LockOutcome = { ok: true; lock: ExtensionLock; recoveryCode?: string } | { ok: false; reason: "wrong" | "wait" | "invalid"; retryAt?: string };

/** Check a PIN (or a recovery code) and count the failures. */
export async function tryLock(userId: string, extensionId: string, lock: ExtensionLock, secret: { pin: string } | { code: string }, now = Date.now()): Promise<LockOutcome> {
  if (lock.blockedUntil && Date.parse(lock.blockedUntil) > now) return { ok: false, reason: "wait", retryAt: lock.blockedUntil };
  const right = "pin" in secret ? isPin(secret.pin) && await matches(secret.pin, lock.pin) : await matches(cleanCode(secret.code), lock.recovery);
  if (right) {
    const next = lock.failures ? { ...lock, failures: 0, blockedUntil: undefined } : lock;
    if (next !== lock) await saveLock(userId, extensionId, next);
    return { ok: true, lock: next };
  }
  const failures = lock.failures + 1;
  const wait = waitAfter(failures);
  const blockedUntil = wait ? new Date(now + wait).toISOString() : undefined;
  await saveLock(userId, extensionId, { ...lock, failures, blockedUntil });
  return { ok: false, reason: wait ? "wait" : "wrong", retryAt: blockedUntil };
}

/** A new lock (or a new PIN for an existing one). Returns the recovery code, shown once. */
export async function newLock(pin: string, previous?: ExtensionLock, minutes?: number) {
  const code = recoveryCode();
  const lock: ExtensionLock = {
    pin: await hash(pin), recovery: await hash(cleanCode(code)),
    minutes: LOCK_MINUTES.includes(minutes as never) ? minutes! : previous?.minutes ?? DEFAULT_LOCK_MINUTES,
    epoch: (previous?.epoch ?? 0) + 1, failures: 0,
  };
  return { lock, recoveryCode: code };
}
