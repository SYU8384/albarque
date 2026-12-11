// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import { installExtension, saveCompanion, saveLock, settingsRevision } from "./store";
import { diaryExtension } from "@/lib/extensions/bundled/diary";

/** One install row behind a tiny stand-in for the database client, with a hook between a read and a write. */
function fakeDb(settings: Record<string, unknown>) {
  const row = { extension_id: "org.albarque.diary", version: "1", schema_version: 1, enabled: true, pinned: false, pin_order: 0, granted_permissions: [], settings, installed_at: "2026-12-11T00:00:00.000Z", updated_at: "2026-12-11T00:00:00.000Z" };
  let beforeWrite: (() => Promise<void>) | undefined;
  let missOnce = false;
  const db = {
    from: () => ({
      select: () => {
        const chain = {
          eq: () => chain,
          order: () => chain,
          // The first lookup can be told to miss, as for a request that started before the install existed.
          maybeSingle: async () => ({ data: missOnce ? ((missOnce = false), null) : structuredClone(row), error: null }),
          then: (done: (value: unknown) => void) => done({ data: [], error: null }),
        };
        return chain;
      },
      update: (values: { settings: Record<string, unknown>; updated_at: string }) => {
        const filters: [string, unknown][] = [];
        const chain = {
          eq: (column: string, value: unknown) => { filters.push([column, value]); return chain; },
          is: (column: string, value: unknown) => { filters.push([column, value]); return chain; },
          select: async () => {
            const hook = beforeWrite; beforeWrite = undefined;
            if (hook) await hook();
            const matches = filters.every(([column, value]) =>
              column === "installed_at" ? row.installed_at === value
              : column !== "settings->>rev" || (value === null ? row.settings.rev === undefined : String(row.settings.rev) === value));
            if (!matches) return { data: [], error: null };
            Object.assign(row, values, { updated_at: "2026-12-11T00:00:00.000Z" }); // a fixed clock: the timestamp never changes
            return { data: [structuredClone(row)], error: null };
          },
        };
        return chain;
      },
    }),
  };
  (db.from as unknown as () => Record<string, unknown>) = ((original) => () => ({
    ...original(),
    // A second first-install finds the row already there: insert-only adds nothing.
    upsert: (_row: unknown, options: { ignoreDuplicates?: boolean }) => ({ select: async () => (options.ignoreDuplicates ? { data: [], error: null } : (Object.assign(row, _row), { data: [structuredClone(row)], error: null })) }),
  }))(db.from);
  return { db: db as never, row, setBeforeWrite: (hook: () => Promise<void>) => { beforeWrite = hook; }, missNextLookup: () => { missOnce = true; } };
}

describe("install settings writes", () => {
  it("count each write and never undo a lock set between a read and a write, even on the same clock tick", async () => {
    const { db, row, setBeforeWrite } = fakeDb({ companion: { reminder: true } });
    const lock = { pin: "hashed", recovery: "r", epoch: 1, minutes: 15 };
    // The reminder reads the settings, then the user turns the PIN lock on before the reminder writes.
    setBeforeWrite(() => saveLock("user", "org.albarque.diary", lock as never, db).then(() => undefined));
    await saveCompanion("user", "org.albarque.diary", { state: { lastReminderDay: "2026-12-11" } }, db);
    expect(row.settings).toMatchObject({ lock, companionState: { lastReminderDay: "2026-12-11" } });
    expect(settingsRevision(row.settings)).toBe(2);
  });

  it("never overwrite a lock when two first installs race", async () => {
    const lock = { pin: "hashed", recovery: "r", epoch: 1, minutes: 15 };
    const { db, row, missNextLookup } = fakeDb({ lock, rev: 3 });
    missNextLookup();
    await installExtension("user", diaryExtension, { timeZone: "Asia/Tokyo" }, db);
    expect(row.settings).toMatchObject({ lock, timeZone: "Asia/Tokyo", rev: 4 });
  });

  it("never write a removed install's settings over a reinstall at the same revision", async () => {
    const { db, row, setBeforeWrite } = fakeDb({ companion: { reminder: true }, rev: 1 });
    const lock = { pin: "hashed", recovery: "r", epoch: 1, minutes: 15 };
    // The reminder reads revision 1; meanwhile the user reinstalls and sets a PIN, which is revision 1 of the new install.
    setBeforeWrite(async () => { Object.assign(row, { installed_at: "2026-12-11T01:00:00.000Z", settings: { lock, rev: 1 } }); });
    await saveCompanion("user", "org.albarque.diary", { state: { lastReminderDay: "2026-12-11" } }, db);
    expect(row.settings).toMatchObject({ lock, companionState: { lastReminderDay: "2026-12-11" }, rev: 2 });
    expect(row.settings).not.toHaveProperty("companion");
  });

  it("leave a reinstall alone when a write names the install it read", async () => {
    const { db, row } = fakeDb({ rev: 1 });
    Object.assign(row, { installed_at: "2026-12-11T01:00:00.000Z" });
    await expect(saveCompanion("user", "org.albarque.diary", { state: { lastReminderDay: "2026-12-11" } }, db, "2026-12-11T00:00:00.000Z")).rejects.toMatchObject({ code: "not_installed" });
    expect(row.settings).toEqual({ rev: 1 });
  });
});
