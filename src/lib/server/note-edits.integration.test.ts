// @vitest-environment node
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LOCAL_USER_ID } from "@/lib/local-user";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { openLocalDatabase, type LocalDatabase } from "./local-db/database";

/**
 * Phase 4f-iv against the real schema: the Manager's note tools, a new note
 * saved directly, and an edit that waits for approval and is refused when
 * the note changed in the meantime.
 */
vi.mock("next/headers", () => ({ cookies: () => { throw new Error("Local mode read the hosted session cookies."); } }));

const OTHER_USER_ID = "00000000-0000-4000-8000-0000000000cc";
let database: LocalDatabase;
const store = globalThis as typeof globalThis & { __albarqueLocalDatabase?: Promise<LocalDatabase> };

beforeAll(async () => {
  database = await openLocalDatabase({ migrationsDir: path.join(process.cwd(), "db/migrations") });
  store.__albarqueLocalDatabase = Promise.resolve(database);
  vi.stubEnv("ALBARQUE_DATABASE", "local");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  await database.pg.query("insert into auth.users (id, email) values ($1, 'other@example.test') on conflict do nothing", [OTHER_USER_ID]);
  // Load the server modules here, under this hook's long timeout: a first
  // import inside a test can pass the 5-second test limit on a busy machine.
  await Promise.all([import("./manager-action-tools"), import("./manager-chat-actions"), import("./manager-proposal-store"), import("./note-edit-snapshot"), import("./review-store"), import("./workspace-mutation-store")]);
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  store.__albarqueLocalDatabase = undefined;
  await database?.close();
});

async function saveNote(title: string, bodyMd: string) {
  const { applyWorkspaceMutationsDirectly } = await import("./workspace-mutation-store");
  const mutation: ProposedWorkspaceMutation = { id: randomUUID(), kind: "create_note", title, folderPath: "Projects", noteType: "research", bodyMd };
  const applied = await applyWorkspaceMutationsDirectly(LOCAL_USER_ID, [mutation], undefined, { audit: { sourceType: "chat", sourceId: randomUUID(), commandText: "test" } });
  const ref = applied.appliedRefs?.find((item) => item.mutationId === mutation.id && item.objectType === "note");
  if (!ref) throw new Error("note not saved");
  return ref.objectId;
}
const bodyOf = async (id: string) => (await database.pg.query<{ body_md: string }>("select body_md from public.notes where id = $1", [id])).rows[0]?.body_md;

describe("a new note", () => {
  it("is saved with its own ID, which the reply link uses", async () => {
    const id = await saveNote("Grant ideas", "First idea");
    expect(await bodyOf(id)).toBe("First idea");
    const { notesSavedReply } = await import("./manager-chat-actions");
    expect(notesSavedReply("en", [{ id, title: "Grant ideas" }])).toBe(`Saved note: [Grant ideas](/knowledge?view=notes&note=${id})`);
  });
});

describe("the Manager's note tools", () => {
  it("list and read only this user's notes that aren't archived", async () => {
    const mine = await saveNote("Reading list", "Line one\nLine two");
    const archived = await saveNote("Old plan", "gone");
    await database.pg.query("update public.notes set trust_state = 'archived' where id = $1", [archived]);
    const foreign = randomUUID();
    await database.pg.query("insert into public.notes (id, user_id, folder_path, title, note_type, body_md, created_by) values ($1, $2, 'Projects', 'Their note', 'research', 'private', 'user')", [foreign, OTHER_USER_ID]);
    const { createManagerActionTools } = await import("./manager-action-tools");
    const tools = createManagerActionTools(LOCAL_USER_ID, "turn");
    const listed = await tools.execute("list_notes", {}) as { notes: Array<{ id: string }> };
    expect(listed.notes.map((note) => note.id)).toContain(mine);
    expect(listed.notes.map((note) => note.id)).not.toContain(archived);
    expect(listed.notes.map((note) => note.id)).not.toContain(foreign);
    expect((await tools.execute("list_notes", { query: "reading" }) as { notes: Array<{ id: string }> }).notes.map((note) => note.id)).toEqual([mine]);
    expect(await tools.execute("read_note", { noteId: mine })).toMatchObject({ id: mine, title: "Reading list", bodyMd: "Line one\nLine two", nextOffset: null });
    await expect(tools.execute("read_note", { noteId: foreign })).rejects.toThrow("NOTE_NOT_FOUND");
    await expect(tools.execute("read_note", { noteId: archived })).rejects.toThrow("NOTE_NOT_FOUND");
    await expect(tools.execute("read_note", { noteId: "not-a-uuid" })).rejects.toThrow("TOOL_INVALID_ARGUMENTS");
  });
});

describe("an edit to an existing note", () => {
  async function suggestEdit(noteId: string, bodyMd: string) {
    const { attachNoteSnapshots } = await import("./note-edit-snapshot");
    const { createManagerProposalPacket } = await import("./manager-proposal-store");
    const edit: ProposedWorkspaceMutation = { id: randomUUID(), kind: "update_note", noteId, patch: { bodyMd } };
    const { mutations, titles } = await attachNoteSnapshots(LOCAL_USER_ID, [edit]);
    const packetId = await createManagerProposalPacket(LOCAL_USER_ID, { sourceId: randomUUID(), userMessage: "Tidy my note", reply: "Suggested", mutations, memoryEntryIds: [] });
    if (!packetId) throw new Error("no proposal");
    return { packetId, titles };
  }

  it("is dropped when the note isn't this user's", async () => {
    const { attachNoteSnapshots } = await import("./note-edit-snapshot");
    const foreign = randomUUID();
    await database.pg.query("insert into public.notes (id, user_id, folder_path, title, note_type, body_md, created_by) values ($1, $2, 'Projects', 'Theirs', 'research', 'x', 'user')", [foreign, OTHER_USER_ID]);
    const result = await attachNoteSnapshots(LOCAL_USER_ID, [{ id: randomUUID(), kind: "update_note", noteId: foreign, patch: { bodyMd: "mine now" } }]);
    expect(result).toEqual({ mutations: [], titles: [] });
  });

  it("shows the current note beside the change, and applies only on approval", async () => {
    const noteId = await saveNote("Weekly plan", "Monday: write\nTuesday: read");
    const { packetId, titles } = await suggestEdit(noteId, "Monday: write\nTuesday: review drafts");
    expect(titles).toEqual(["Weekly plan"]);
    expect(await bodyOf(noteId)).toBe("Monday: write\nTuesday: read");
    const { getReviewPacket, updateReviewPacket } = await import("./review-store");
    const packet = await getReviewPacket(LOCAL_USER_ID, packetId);
    expect(packet.currentNotes).toEqual([expect.objectContaining({ id: noteId, title: "Weekly plan", bodyMd: "Monday: write\nTuesday: read", changed: false })]);
    expect(packet.mutations[0]).toMatchObject({ kind: "update_note", noteId, targetSnapshot: { table: "notes", id: noteId } });
    await updateReviewPacket(LOCAL_USER_ID, packetId, { action: "approve_selected" });
    expect(await bodyOf(noteId)).toBe("Monday: write\nTuesday: review drafts");
  });

  it("is refused when the note changed after the suggestion, and leaves the user's change alone", async () => {
    const noteId = await saveNote("Reading notes", "Chapter 1");
    const { packetId } = await suggestEdit(noteId, "Chapter 1, summarised");
    await database.pg.query("update public.notes set body_md = 'Chapter 1 and my own addition', updated_at = now() where id = $1", [noteId]);
    const { getReviewPacket, updateReviewPacket } = await import("./review-store");
    expect((await getReviewPacket(LOCAL_USER_ID, packetId)).currentNotes?.[0].changed).toBe(true);
    await expect(updateReviewPacket(LOCAL_USER_ID, packetId, { action: "approve_selected" })).rejects.toThrow(/changed after the edit was suggested/);
    expect(await bodyOf(noteId)).toBe("Chapter 1 and my own addition");
  });
});
