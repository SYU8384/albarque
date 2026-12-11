// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({}) }));
import { saveCompanion, saveLock, settingsRevision } from "./store";

/** One install row behind a tiny stand-in for the database client, with a hook between a read and a write. */
function fakeDb(settings: Record<string, unknown>) {
  const row = { extension_id: "org.albarque.diary", version: "1", schema_version: 1, enabled: true, pinned: false, pin_order: 0, granted_permissions: [], settings, installed_at: "", updated_at: "2026-12-11T00:00:00.000Z" };
  let beforeWrite: (() => Promise<void>) | undefined;
  const db = {
    from: () => ({
      select: () => {
        const chain = { eq: () => chain, maybeSingle: async () => ({ data: structuredClone(row), error: null }) };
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
            const matches = filters.every(([column, value]) => column !== "settings->>rev" || (value === null ? row.settings.rev === undefined : String(row.settings.rev) === value));
            if (!matches) return { data: [], error: null };
            Object.assign(row, values, { updated_at: "2026-12-11T00:00:00.000Z" }); // a fixed clock: the timestamp never changes
            return { data: [structuredClone(row)], error: null };
          },
        };
        return chain;
      },
    }),
  };
  return { db: db as never, row, setBeforeWrite: (hook: () => Promise<void>) => { beforeWrite = hook; } };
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
});
