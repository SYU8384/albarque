import { describe, expect, it } from "vitest";
import {
  createBackupNote,
  listCanonicalNotesForUser,
  listCanonicalBackupFoldersForUser,
  restoreCanonicalBackupFolder,
  stripBackupMetadataHeader
} from "./regenerate-agent-notes";

type Row = Record<string, any>;

describe("canonical note regeneration backups", () => {
  it("creates schema-compatible archived backup notes", async () => {
    const db = new MemoryDb();

    await createBackupNote({
      userId: "u1",
      title: "AGENTS.md",
      originalBody: "# AGENTS.md",
      originalFolder: "OpenClaw",
      backupPath: "OpenClaw/_backup_2026-06-24T00-00-00-000Z",
      backupTimestamp: "2026-06-24T00:00:00.000Z",
      sourceLocale: "en",
      targetLocale: "zh-CN",
      db: db as never
    });

    db.rows.notes.push(
      { user_id: "u1", folder_path: "OpenClaw/_backup_legacy", title: "IDENTITY.md", trust_state: "archived" },
      { user_id: "u2", folder_path: "OpenClaw/_backup_foreign", title: "AGENTS.md", trust_state: "archived" },
      { user_id: "u1", folder_path: "OpenClaw/_backup_working", title: "AGENTS.md", trust_state: "working" }
    );

    expect(db.rows.note_folders).toEqual([]);
    expect(db.rows.notes[0]).toMatchObject({
      user_id: "u1",
      folder_path: "OpenClaw/_backup_2026-06-24T00-00-00-000Z",
      title: "AGENTS.md",
      note_type: "archive",
      trust_state: "archived",
      created_by: "agent"
    });
    expect(db.rows.notes[0]).not.toHaveProperty("folder_id");
    expect(await listCanonicalBackupFoldersForUser("u1", db as never)).toMatchObject([
      { backupPath: "OpenClaw/_backup_2026-06-24T00-00-00-000Z", titles: ["AGENTS.md"], noteCount: 1 }
    ]);
  });

  it("excludes backup folders from current canonical note listing", async () => {
    const db = new MemoryDb({
      notes: [
        { id: "current", user_id: "u1", folder_path: "OpenClaw", title: "AGENTS.md", body_md: "current" },
        { id: "legacy", user_id: "u1", folder_path: "OpenClaw", title: "IDENTITY.md", body_md: "legacy" },
        { id: "backup", user_id: "u1", folder_path: "OpenClaw/_backup_2026", title: "IDENTITY.md", body_md: "backup" }
      ]
    });

    await expect(listCanonicalNotesForUser("u1", db as never)).resolves.toEqual([
      { id: "current", title: "AGENTS.md", bodyMd: "current", folderPath: "OpenClaw" }
    ]);
  });

  const backupPath = "OpenClaw/_backup_2026-06-21T12-00-00-000Z";
  const legacy = {
    id: "backup-identity", user_id: "u1", folder_path: backupPath,
    title: "IDENTITY.md", trust_state: "archived", body_md: "Legacy identity"
  };
  const current = {
    id: "current-agents", user_id: "u1", folder_path: "",
    title: " agents.md ", note_type: "skill", body_md: "Current AGENTS", trust_state: "approved",
    updated_at: "2026-06-24T00:00:00.000Z", frontmatter_json: { keep: true }
  };
  const backup = {
    id: "backup-agents", user_id: "u1", folder_path: backupPath,
    title: "AGENTS.md", trust_state: "archived",
    body_md: "<!--\nOriginal title: AGENTS.md\n-->\n\nRestored AGENTS"
  };
  const settings = { user_id: "u1", agents_note_id: current.id };

  it("restores only the current manager note in place and can roll back from its safety copy", async () => {
    const db = new MemoryDb({
      notes: [{ ...current }, { ...backup }, { ...legacy }],
      workspace_settings: [{ ...settings }]
    });

    const result = await restoreCanonicalBackupFolder("u1", backupPath, db as never);

    expect(result.restoredNote).toMatchObject({ id: current.id, bodyMd: "Restored AGENTS" });
    expect(db.rows.notes[0]).toEqual({ ...current, body_md: "Restored AGENTS", updated_at: result.restoredNote.updatedAt });
    expect(db.rows.notes[1]).toEqual(backup);
    expect(db.rows.notes[2]).toEqual(legacy);
    expect(db.rows.notes[3]).toMatchObject({ folder_path: result.preRestoreBackupPath, trust_state: "archived" });
    expect(db.rows.workspace_settings).toEqual([settings]);
    expect(db.rows.note_folders).toEqual([]);

    await expect(restoreCanonicalBackupFolder("u1", result.preRestoreBackupPath, db as never))
      .resolves.toMatchObject({ restoredNote: { id: current.id, bodyMd: "Current AGENTS" } });
  });

  it("rejects a legacy-only or foreign backup without writing any notes", async () => {
    const notes = [current, legacy, { ...backup, user_id: "u2" }];
    const db = new MemoryDb({ notes: notes.map(row => ({ ...row })), workspace_settings: [settings] });

    await expect(listCanonicalBackupFoldersForUser("u1", db as never)).resolves.toEqual([]);
    await expect(restoreCanonicalBackupFolder("u1", backupPath, db as never)).rejects.toThrow("no manager note");
    expect(db.rows.notes).toEqual(notes);
  });

  it("requires the owner's current manager note before creating a safety backup", async () => {
    const notes = [{ ...current, user_id: "u2" }, backup];
    const db = new MemoryDb({ notes: notes.map(row => ({ ...row })), workspace_settings: [settings] });

    await expect(restoreCanonicalBackupFolder("u1", backupPath, db as never)).rejects.toThrow("current manager note");
    expect(db.rows.notes).toEqual(notes);
  });

  it("preserves a concurrent edit and keeps the safety backup", async () => {
    const db = new MemoryDb({ notes: [{ ...current }, { ...backup }], workspace_settings: [settings] });
    db.afterInsert = () => Object.assign(db.rows.notes[0], { body_md: "Concurrent edit", updated_at: "2026-11-13T00:00:00Z" });

    await expect(restoreCanonicalBackupFolder("u1", backupPath, db as never)).rejects.toThrow("changed during recovery");
    expect(db.rows.notes[0].body_md).toBe("Concurrent edit");
    expect(db.rows.notes[2].body_md).toContain("Current AGENTS");
  });

  it("strips backup metadata comments", () => {
    expect(stripBackupMetadataHeader("<!-- meta -->\n\n# Body")).toBe("# Body");
  });
});

class MemoryDb {
  rows: Record<string, Row[]>;
  afterInsert?: () => void;

  constructor(seed: Partial<Record<string, Row[]>> = {}) {
    this.rows = {
      note_folders: [],
      notes: [],
      workspace_settings: [],
      ...seed
    };
  }

  from(table: string) {
    if (!this.rows[table]) this.rows[table] = [];
    return new TableQuery(this, table);
  }
}

class TableQuery {
  private filters: Array<{ key: string; value: unknown; insensitive?: boolean }> = [];
  private updateRow: Row | null = null;

  constructor(private db: MemoryDb, private table: string) {}

  select() {
    return this;
  }

  eq(key: string, value: unknown) {
    this.filters.push({ key, value });
    return this;
  }

  ilike(key: string, value: string) {
    this.filters.push({ key, value: value.toLowerCase(), insensitive: true });
    return this;
  }

  insert(row: Row) {
    const inserted = { id: row.id ?? `${this.table}-${this.db.rows[this.table].length + 1}`, ...row };
    this.db.rows[this.table].push(inserted);
    this.db.afterInsert?.();
    return new WriteResult(inserted);
  }

  update(row: Row) {
    this.updateRow = row;
    return this;
  }

  maybeSingle() {
    const rows = this.filtered();
    this.applyUpdate(rows);
    return Promise.resolve({ data: rows[0] ? { ...rows[0] } : null, error: null });
  }

  then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: Row[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ) {
    const rows = this.filtered();
    this.applyUpdate(rows);
    return Promise.resolve({ data: rows.map(row => ({ ...row })), error: null }).then(onfulfilled, onrejected);
  }

  private filtered() {
    return this.db.rows[this.table].filter((row) => this.filters.every((filter) => (filter.insensitive ? String(row[filter.key]).toLowerCase() : row[filter.key]) === filter.value));
  }

  private applyUpdate(rows: Row[]) {
    if (!this.updateRow) return;
    for (const row of rows) {
      Object.assign(row, this.updateRow);
    }
    this.updateRow = null;
  }
}

class WriteResult {
  constructor(private row: Row) {}

  select() {
    return this;
  }

  single() {
    return Promise.resolve({ data: this.row, error: null });
  }

  then<TResult1 = { data: Row; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: Row; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ) {
    return Promise.resolve({ data: this.row, error: null }).then(onfulfilled, onrejected);
  }
}
