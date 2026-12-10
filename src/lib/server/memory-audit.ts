import type { SupabaseClient } from "@supabase/supabase-js";
import type { SourceType } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { createMemoryAuditSuggestions } from "./canonical-memory";

type SupabaseLike = Pick<SupabaseClient, "from">;

export type MemoryAuditNoteRow = {
  id: string;
  user_id: string;
  folder_path: string;
  title: string;
  note_type: string;
  body_md: string;
  trust_state: string;
  tags?: string[];
  updated_at: string;
};

export type MemoryAuditSuggestionLine = {
  userId: string;
  bodyMd: string;
  sourceLabel: string;
  sourceType: SourceType | "system";
  capturedAt: string;
};

const secretPattern =
  /(api[_-]?key|secret|password|passwd|private[_-]?key|service[_-]?role|access[_-]?token|refresh[_-]?token|authorization:\s*bearer|sk-[a-z0-9_-]{8,})/i;
const reviewSignalPattern =
  /\b(maybe|might|probably|seems|appears|possibly|inferred|guess|unclear|no longer|used to|previously|outdated|changed from|review|reconfirm|duplicate|conflict|stale)\b/i;

export function buildMemoryAuditSuggestionLines(
  userId: string,
  rows: MemoryAuditNoteRow[],
  _now = new Date()
): MemoryAuditSuggestionLine[] {
  return rows
    .filter((row) => row.user_id === userId)
    .filter(isAuditableMemorySource)
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at))
    .slice(0, 20)
    .flatMap((row) =>
      extractAuditLines(row.body_md)
        .filter((line) => !secretPattern.test(line))
        .map((line) => ({
          userId,
          bodyMd: reviewSignalPattern.test(line) ? line : `Review whether this should become durable memory: ${line}`,
          sourceLabel: `Memory audit from ${row.title}`,
          sourceType: "system" as const,
          capturedAt: row.updated_at
        }))
    )
    .slice(0, 10);
}

export async function runMemoryAuditPromotions(now = new Date(), db: SupabaseLike = createSupabaseAdmin(), since?: string) {
  let query = db
    .from("notes")
    .select("id,user_id,folder_path,title,note_type,body_md,trust_state,tags,updated_at")
    .neq("trust_state", "rejected")
    .neq("trust_state", "archived");
  if (since) query = query.gt("updated_at", since);
  const rows = await checkedArray<MemoryAuditNoteRow>(query.order("updated_at", { ascending: false }).limit(1000));
  const userIds = Array.from(new Set(rows.map((row) => row.user_id)));
  let suggestionsCreated = 0;
  let suggestionsSuppressed = 0;

  for (const userId of userIds) {
    const lines = buildMemoryAuditSuggestionLines(userId, rows, now);
    const result = await createMemoryAuditSuggestions(userId, lines, db);
    suggestionsCreated += result.created;
    suggestionsSuppressed += result.suppressed;
  }

  return {
    usersScanned: userIds.length,
    suggestionsCreated,
    suggestionsSuppressed
  };
}

const AUDIT_STATE_KEY = "memory_audit:last_ran_at";

/**
 * Desktop background queue. Only notes changed since the previous run are
 * read, so a line the person already dismissed is not suggested again.
 */
export async function drainMemoryAudit(db: SupabaseLike = createSupabaseAdmin(), now = new Date()) {
  const [state] = await checkedArray<{ last_ran_at: string | null }>(
    db.from("runtime_job_state").select("last_ran_at").eq("job_key", AUDIT_STATE_KEY).limit(1)
  );
  const result = await runMemoryAuditPromotions(now, db, state?.last_ran_at ?? undefined);
  const stamp = now.toISOString();
  const { error } = await db.from("runtime_job_state").upsert({ job_key: AUDIT_STATE_KEY, last_ran_at: stamp, updated_at: stamp }, { onConflict: "job_key" });
  if (error) throw new Error(error.message);
  return { processed: result.suggestionsCreated };
}

function isAuditableMemorySource(row: MemoryAuditNoteRow) {
  if (row.trust_state !== "working" && row.trust_state !== "candidate") {
    return false;
  }

  return (
    row.note_type === "memory" &&
    (/^Memory\/Daily\/\d{4}\/\d{2}$/.test(row.folder_path) ||
      row.folder_path.toLowerCase().includes("session") ||
      (row.tags ?? []).some((tag) => tag.toLowerCase().includes("session")))
  );
}

function extractAuditLines(bodyMd: string) {
  return bodyMd
    .split("\n")
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter((line) => line.length >= 20)
    .filter((line) => !line.startsWith("#"))
    .filter((line) => !line.toLowerCase().startsWith("source:"))
    .slice(0, 30);
}

async function checked<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function checkedArray<T>(query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  return (await checked(query)) ?? [];
}
