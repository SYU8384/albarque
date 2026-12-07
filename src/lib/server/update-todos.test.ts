import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveUpdateTodo } from "./update-todos";
import { getTaskNote, saveTaskNote } from "./task-notes";
import type { createSupabaseAdmin } from "./supabase-admin";

vi.mock("./task-notes", async importOriginal => ({
  ...await importOriginal<typeof import("./task-notes")>(),
  getTaskNote: vi.fn(),
  saveTaskNote: vi.fn(),
}));

const input = {
  messageId: "91c49a88-81c2-4eb1-8cd1-19d7dccd46c4",
  title: "  Decide whether to attend USRA  ",
  notes: "Book the shared ride if attending.",
};

function setup() {
  const ownedUpdate = { metadata: { updateFinding: {} } };
  const task = { title: input.title.trim(), status: "open", completed_at: null, updated_at: "2026-11-07" };
  const lookup = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: ownedUpdate }) };
  const query = {
    upsert: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: task }),
  };
  const db = {
    from: vi.fn((table: string) => table === "manager_conversation_messages" ? lookup : query),
  } as unknown as ReturnType<typeof createSupabaseAdmin>;
  return { db, lookup, query, task };
}

beforeEach(() => vi.resetAllMocks());

describe("saving a to-do from an update", () => {
  it("checks source ownership before writing", async () => {
    const { db, lookup, query } = setup();
    lookup.maybeSingle.mockResolvedValue({ data: null });
    await expect(saveUpdateTodo("other-user", input, db)).rejects.toMatchObject({ status: 404 });
    expect(lookup.eq).toHaveBeenCalledWith("user_id", "other-user");
    expect(query.upsert).not.toHaveBeenCalled();
  });

  it("retries the same task and publishes it after the notes save", async () => {
    const { db, query, task } = setup();
    const pending = { ...task, status: "waiting", blocked_reason: "update_todo_notes_pending" };
    query.maybeSingle
      .mockResolvedValueOnce({ data: pending })
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: pending })
      .mockResolvedValueOnce({ data: task });
    vi.mocked(getTaskNote).mockResolvedValue(null);
    vi.mocked(saveTaskNote).mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce({ id: "note", bodyMd: input.notes, updatedAt: "2026-11-07" });

    await expect(saveUpdateTodo("owner", input, db)).rejects.toMatchObject({ status: 503 });
    expect(query.update).not.toHaveBeenCalled();
    const result = await saveUpdateTodo("owner", input, db);
    expect(result).toMatchObject({ title: input.title.trim(), status: "open", sourceType: "update", sourceId: input.messageId });
    expect(query.upsert.mock.calls.map(([row]) => row.id)).toEqual([result.id, result.id]);
    expect(saveTaskNote).toHaveBeenLastCalledWith("owner", result.id, { notes: input.notes, expectedNoteUpdatedAt: null }, db);
    expect(query.update).toHaveBeenCalledOnce();
  });
});

it("persists the original message, linked email, and date-only deadline for a Today request", async () => {
  const { db, lookup, query, task } = setup();
  const emailId = "11111111-1111-4111-8111-111111111111";
  lookup.maybeSingle.mockResolvedValue({ data: { metadata: { todayReview: { kind: "email", sourceIds: [emailId] } } } });
  query.maybeSingle.mockResolvedValue({ data: { ...task, source_email_message_id: emailId, deadline_date: "2026-11-20" } });
  const draft = { ...input, emailId, deadline: "2026-11-20" };
  await expect(saveUpdateTodo("owner", draft, db)).resolves.toMatchObject({
    sourceId: input.messageId, sourceEmailMessageId: emailId, deadlineDate: draft.deadline,
  });
  expect(query.upsert).toHaveBeenCalledWith(expect.objectContaining({
    source_id: input.messageId, source_email_message_id: emailId, deadline_date: draft.deadline,
  }), expect.anything());
  await expect(saveUpdateTodo("owner", { ...draft, emailId: input.messageId }, db)).rejects.toMatchObject({ status: 404 });
  expect(query.upsert).toHaveBeenCalledOnce();
});
