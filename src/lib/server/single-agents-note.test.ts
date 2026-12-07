import { describe, expect, it } from "vitest";
import { ensureSingleAgentsNote } from "./single-agents-note";

type Row = Record<string, any>;

describe("single AGENTS.md migration", () => {
  it("merges legacy root notes, preserves backups, and is idempotent", async () => {
    const db = new MemoryDb({
      notes: [
        legacyNote("identity-1", "IDENTITY.md", "# IDENTITY.md\nManager identity"),
        legacyNote("user-1", "USER.md", "# USER.md\nCreator profile")
      ],
      canonical_memory_entries: [
        {
          id: "entry-1",
          user_id: "u1",
          section: "preferences",
          body_md: "Prefers concise approval prompts.",
          normalized_key: "prefers-concise-approval-prompts",
          status: "active",
          confidence: "high",
          sensitivity: "normal",
          source_type: "manual",
          source_label: "Memory review",
          reason: "User approved.",
          created_by: "user",
          first_observed_at: "2026-07-04T00:00:00.000Z",
          last_observed_at: "2026-07-04T00:00:00.000Z",
          last_reviewed_at: "2026-07-04T00:00:00.000Z",
          created_at: "2026-07-04T00:00:00.000Z",
          updated_at: "2026-07-04T00:00:00.000Z"
        }
      ]
    });

    const first = await ensureSingleAgentsNote("u1", db as never);

    expect(first.migrated).toBe(true);
    expect(db.rows.note_folders).toEqual([]);
    const agentsNote = db.rows.notes.find((row) => row.title === "AGENTS.md");
    expect(agentsNote?.body_md).toContain("## Migrated legacy notes");
    expect(agentsNote?.body_md).toContain("Manager identity");
    expect(agentsNote?.body_md).toContain("Creator profile");
    expect(agentsNote?.body_md).toContain("Prefers concise approval prompts.");

    expect(db.rows.notes.filter((row) => row.folder_path === "OpenClaw/_backup_single_agents_migration")).toHaveLength(2);
    expect(db.rows.notes.find((row) => row.id === "identity-1")?.trust_state).toBe("archived");
    expect(db.rows.workspace_settings[0]).toMatchObject({
      user_id: "u1",
      agents_note_id: agentsNote?.id,
      identity_note_id: null,
      soul_note_id: null
    });

    const second = await ensureSingleAgentsNote("u1", db as never);

    expect(second).toEqual({ migrated: false, agentsNoteId: agentsNote?.id });
    expect(db.rows.note_folders).toEqual([]);
    expect(db.rows.notes.filter((row) => row.folder_path === "OpenClaw/_backup_single_agents_migration")).toHaveLength(2);
  });
});

function legacyNote(id: string, title: string, bodyMd: string): Row {
  return {
    id,
    user_id: "u1",
    folder_path: "OpenClaw",
    title,
    note_type: "memory",
    body_md: bodyMd,
    frontmatter_json: {},
    trust_state: "approved",
    tags: [],
    updated_at: "2026-07-04T00:00:00.000Z"
  };
}

class MemoryDb {
  rows: Record<string, Row[]>;
  private idCounter = 0;

  constructor(seed: Partial<Record<string, Row[]>> = {}) {
    this.rows = {
      note_folders: [],
      notes: [],
      workspace_settings: [],
      canonical_memory_entries: [],
      ...seed
    };
  }

  nextId(table: string) {
    this.idCounter += 1;
    return `${table}-${this.idCounter}`;
  }

  from(table: string) {
    if (!this.rows[table]) this.rows[table] = [];
    return new Query(this, table);
  }
}

class Query implements PromiseLike<{ data: any; error: null }> {
  private eqFilters: Array<{ key: string; value: unknown }> = [];
  private neqFilters: Array<{ key: string; value: unknown }> = [];
  private inFilters: Array<{ key: string; values: unknown[] }> = [];
  private insertRows: Row[] | null = null;
  private updatePatch: Row | null = null;
  private upsertRow: Row | null = null;

  constructor(private db: MemoryDb, private table: string) {}

  select() {
    return this;
  }

  eq(key: string, value: unknown) {
    this.eqFilters.push({ key, value });
    return this;
  }

  neq(key: string, value: unknown) {
    this.neqFilters.push({ key, value });
    return this;
  }

  in(key: string, values: unknown[]) {
    this.inFilters.push({ key, values });
    return this;
  }

  order() {
    return this;
  }

  insert(row: Row | Row[]) {
    this.insertRows = Array.isArray(row) ? row : [row];
    return this;
  }

  update(row: Row) {
    this.updatePatch = row;
    return this;
  }

  upsert(row: Row) {
    this.upsertRow = row;
    return this;
  }

  maybeSingle() {
    return Promise.resolve({ data: this.matchingRows()[0] ?? null, error: null });
  }

  single() {
    return Promise.resolve({ data: this.execute().data?.[0] ?? null, error: null });
  }

  then<TResult1 = { data: any; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }

  private execute() {
    if (this.insertRows) {
      const inserted = this.insertRows.map((row) => ({ id: row.id ?? this.db.nextId(this.table), ...row }));
      this.db.rows[this.table].push(...inserted);
      return { data: inserted, error: null };
    }

    if (this.upsertRow) {
      const match = this.db.rows[this.table].find(
        (row) =>
          row.user_id === this.upsertRow?.user_id &&
          (this.upsertRow?.path === undefined || row.path === this.upsertRow.path)
      );
      if (match) {
        Object.assign(match, this.upsertRow);
        return { data: [match], error: null };
      }
      const inserted = { id: this.upsertRow.id ?? this.db.nextId(this.table), ...this.upsertRow };
      this.db.rows[this.table].push(inserted);
      return { data: [inserted], error: null };
    }

    if (this.updatePatch) {
      const rows = this.matchingRows();
      for (const row of rows) Object.assign(row, this.updatePatch);
      return { data: rows, error: null };
    }

    return { data: this.matchingRows(), error: null };
  }

  private matchingRows() {
    return this.db.rows[this.table].filter((row) => {
      if (this.eqFilters.some((filter) => row[filter.key] !== filter.value)) return false;
      if (this.neqFilters.some((filter) => row[filter.key] === filter.value)) return false;
      if (this.inFilters.some((filter) => !filter.values.includes(row[filter.key]))) return false;
      return true;
    });
  }
}
