// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupDatabase, KEPT_BACKUPS, KEPT_WEEKLY_BACKUPS, NewerDatabaseError, openLocalDatabase, weeklyBackup, weeklyBackupDue } from "./database";

let root: string;
const dataDir = () => path.join(root, "database");
const backupDir = () => path.join(root, "database-backups");

/** A migrations folder holding the first `count` of a fixed list. */
async function migrations(count: number) {
  const dir = path.join(root, `migrations-${count}`);
  await mkdir(dir, { recursive: true });
  for (let i = 1; i <= count; i += 1) {
    await writeFile(path.join(dir, `000${i}_step.sql`), `create table step_${i} (id int);`);
  }
  return dir;
}

async function open(count: number, extra: { allowNewerSchema?: boolean } = {}) {
  const database = await openLocalDatabase({ dataDir: dataDir(), backupDir: backupDir(), migrationsDir: await migrations(count), ...extra });
  await database.close();
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "albarque-schema-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("opening data from another version", () => {
  it("makes no backup for a new database", async () => {
    await open(2);
    expect(existsSync(backupDir())).toBe(false);
  }, 60_000);

  it("backs the database up before a newer version migrates it", async () => {
    await open(1);
    await open(2);
    const backups = await readdir(backupDir());
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^\d{8}T\d{6}Z-before-0002_step$/);
    // A whole PGlite data folder, which opens as it was: before step 2.
    expect(existsSync(path.join(backupDir(), backups[0], "PG_VERSION"))).toBe(true);
    const copy = await openLocalDatabase({ dataDir: path.join(backupDir(), backups[0]), migrationsDir: await migrations(1) });
    const { rows } = await copy.pg.query<{ name: string }>("select name from albarque_meta.migrations order by name");
    expect(rows.map((r) => r.name)).toEqual(["0001_step.sql"]);
    await copy.close();
  }, 60_000);

  it("refuses data a newer version changed, unless told to open it anyway", async () => {
    await open(2);
    const error = await open(1).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NewerDatabaseError);
    expect((error as NewerDatabaseError).code).toBe("ALBARQUE_NEWER_DATABASE");
    expect((error as NewerDatabaseError).unknownMigrations).toEqual(["0002_step.sql"]);
    await expect(open(1, { allowNewerSchema: true })).resolves.toBeUndefined();
    // The newer version still opens it as before.
    await expect(open(2)).resolves.toBeUndefined();
  }, 60_000);
});

describe("backupDatabase", () => {
  it(`keeps the newest ${KEPT_BACKUPS} copies`, async () => {
    await mkdir(dataDir(), { recursive: true });
    await writeFile(path.join(dataDir(), "PG_VERSION"), "17");
    for (let day = 1; day <= KEPT_BACKUPS + 2; day += 1) {
      await backupDatabase(dataDir(), backupDir(), `000${day}_step`, new Date(Date.UTC(2026, 11, day)));
    }
    const kept = (await readdir(backupDir())).sort();
    expect(kept).toHaveLength(KEPT_BACKUPS);
    expect(kept[0]).toMatch(/^20261203T/);
  });
});

describe("weekly backups", () => {
  it("copies an existing database once a week, even with no migration due", async () => {
    await open(2);
    expect(existsSync(backupDir())).toBe(false);
    await open(2);
    const first = await readdir(backupDir());
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/^\d{8}T\d{6}Z-weekly$/);
    await open(2);
    expect(await readdir(backupDir())).toEqual(first);
  }, 60_000);

  it(`is due after seven days and keeps the newest ${KEPT_WEEKLY_BACKUPS}`, async () => {
    await mkdir(dataDir(), { recursive: true });
    await writeFile(path.join(dataDir(), "PG_VERSION"), "17");
    expect(await weeklyBackupDue(backupDir(), new Date(Date.UTC(2026, 11, 1)))).toBe(true);
    for (const day of [1, 8, 15, 22]) await weeklyBackup(dataDir(), backupDir(), new Date(Date.UTC(2026, 11, day)));
    // A migration copy is pruned separately and never counts as a weekly one.
    await backupDatabase(dataDir(), backupDir(), "0009_step", new Date(Date.UTC(2026, 11, 23)));
    expect(await weeklyBackupDue(backupDir(), new Date(Date.UTC(2026, 11, 28)))).toBe(false);
    expect(await weeklyBackupDue(backupDir(), new Date(Date.UTC(2026, 11, 29)))).toBe(true);
    const kept = (await readdir(backupDir())).sort();
    expect(kept.filter((n) => n.endsWith("-weekly"))).toEqual(["20261215T000000Z-weekly", "20261222T000000Z-weekly"]);
    expect(kept.filter((n) => n.includes("-before-"))).toHaveLength(1);
  });
});
