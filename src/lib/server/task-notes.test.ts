import { describe, expect, it, vi } from "vitest";
import { getTaskNote, saveTaskNote } from "./task-notes";
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: vi.fn() }));
function database(task: unknown, note: unknown = null, error: unknown = null) {
  const filters: [string, unknown][] = [];
  const writes: unknown[] = [];
  const from = vi.fn((table: string) => {
    const q = {
      select: () => q,
      eq: (key: string, value: unknown) => {
        filters.push([key, value]);
        return q;
      },
      insert: (value: unknown) => {
        writes.push(value);
        return q;
      },
      update: (value: unknown) => {
        writes.push(value);
        return q;
      },
      maybeSingle: async () => ({
        data: table === "workspace_tasks" ? task : note,
        error: table === "workspace_tasks" ? null : error,
      }),
      single: async () => ({ data: note, error }),
    };
    return q;
  });
  return {
    db: { from } as unknown as NonNullable<Parameters<typeof saveTaskNote>[3]>,
    filters,
    writes,
    from,
  };
}
describe("private task notes", () => {
  it("rejects another owner's task before accessing notes", async () => {
    const d = database(null);
    await expect(
      saveTaskNote(
        "other",
        "task",
        { notes: "private", expectedNoteUpdatedAt: null },
        d.db,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(d.from).toHaveBeenCalledTimes(1);
    expect(d.filters).toContainEqual(["user_id", "other"]);
    expect(d.writes).toEqual([]);
  });
  it("never adopts an unrelated note with a colliding ID", async () => {
    const d = database(
      { id: "task", title: "Title" },
      { id: "task", frontmatter_json: {}, body_md: "unrelated" },
    );
    expect(await getTaskNote("owner", "task", d.db)).toBeNull();
    expect(d.writes).toEqual([]);
  });
  it("creates a deterministic private note without duplicating retries", async () => {
    const d = database(
      { id: "task", title: "Title" },
      { id: "task", body_md: "Notes", updated_at: "stamp" },
    );
    await saveTaskNote(
      "owner",
      "task",
      { notes: "Notes", expectedNoteUpdatedAt: null },
      d.db,
    );
    expect(d.writes[0]).toMatchObject({
      id: "task",
      user_id: "owner",
      note_type: "user",
      folder_path: "Notes/Tasks",
      frontmatter_json: { linkedTaskId: "task" },
    });
    const retry = database({ id: "task", title: "Title" }, null, {
      code: "23505",
    });
    await expect(
      saveTaskNote(
        "owner",
        "task",
        { notes: "Notes", expectedNoteUpdatedAt: null },
        retry.db,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("checks saved version, owner and linkage before changing a note", async () => {
    const d = database({ id: "task", title: "Title" });
    const stamp = "2026-10-23T00:00:00.000Z";
    await expect(
      saveTaskNote(
        "owner",
        "task",
        { notes: "New", expectedNoteUpdatedAt: stamp },
        d.db,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(d.filters).toEqual(
      expect.arrayContaining([
        ["id", "task"],
        ["user_id", "owner"],
        ["frontmatter_json->>linkedTaskId", "task"],
        ["updated_at", stamp],
      ]),
    );
  });
  it.each([
    null,
    {},
    { notes: 42 },
    { notes: "x", expectedNoteUpdatedAt: "invalid" },
  ])("validates input before database access", async (input) => {
    const d = database(null);
    await expect(
      saveTaskNote("owner", "task", input, d.db),
    ).rejects.toMatchObject({ status: 400 });
    expect(d.from).not.toHaveBeenCalled();
  });
});
