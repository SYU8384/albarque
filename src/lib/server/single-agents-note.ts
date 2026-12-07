import type { SupabaseClient } from "@supabase/supabase-js";
import type { CanonicalMemoryEntry } from "@/lib/types";
import {
  LEGACY_CANONICAL_ROOT_TITLES,
  SINGLE_AGENTS_TITLE,
  buildSingleAgentsDocument,
  isLegacyCanonicalRootTitle,
  isSingleAgentsTitle
} from "@/lib/single-agents";

type SupabaseLike = Pick<SupabaseClient, "from">;

type NoteRow = {
  id: string;
  folder_path: string;
  title: string;
  note_type: string;
  body_md: string;
  frontmatter_json: Record<string, unknown>;
  trust_state: string;
  tags: string[];
  updated_at?: string;
};

type MemoryEntryRow = {
  id: string;
  section: string;
  body_md: string;
  normalized_key: string;
  status: "active" | "suggested" | "archived" | "deleted";
  confidence: "high" | "medium" | "low";
  sensitivity: "normal" | "sensitive";
  source_type: "gmail" | "outlook" | "chat" | "manual" | "system";
  source_label: string | null;
  reason: string | null;
  created_by: "user" | "agent" | "system";
  first_observed_at: string;
  last_observed_at: string;
  last_reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};

const migrationMarker = "<!-- albarque-single-agents-migration:v1 -->";
const migrationBackupPath = "OpenClaw/_backup_single_agents_migration";

export async function ensureSingleAgentsNote(userId: string, db: SupabaseLike) {
  const rootNotes = await listRootCanonicalNotes(userId, db);
  const agentsNote = rootNotes.find((note) => isSingleAgentsTitle(note.title));
  const legacyNotes = rootNotes.filter((note) => isLegacyCanonicalRootTitle(note.title));

  if (agentsNote && legacyNotes.length === 0) {
    await ensureAgentsSettings(userId, agentsNote.id, db);
    return { migrated: false, agentsNoteId: agentsNote.id };
  }

  if (!agentsNote && legacyNotes.length === 0) {
    return { migrated: false, agentsNoteId: undefined };
  }

  for (const legacy of legacyNotes) {
    await backupLegacyNote(userId, legacy, db);
  }

  const activeEntries = await listActiveMemoryEntries(userId, db);
  const mergedBody = buildSingleAgentsDocument({
    baseBody: mergeLegacyNotesIntoAgentsBody(agentsNote?.body_md, legacyNotes),
    entries: activeEntries
  });

  const agentsNoteId = agentsNote
    ? await updateAgentsNote(userId, agentsNote.id, mergedBody, db)
    : await insertAgentsNote(userId, mergedBody, db);

  if (legacyNotes.length > 0) {
    await checked(
      db
        .from("notes")
        .update({ trust_state: "archived", tags: ["legacy-canonical", "single-agents-migrated"], updated_at: new Date().toISOString() })
        .eq("user_id", userId)
        .in("id", legacyNotes.map((note) => note.id))
    );
  }

  await ensureAgentsSettings(userId, agentsNoteId, db);
  return { migrated: legacyNotes.length > 0, agentsNoteId };
}

export async function buildExportedAgentsMarkdown(userId: string, baseBody: string | undefined, db: SupabaseLike) {
  const entries = await listActiveMemoryEntries(userId, db);
  return buildSingleAgentsDocument({ baseBody, entries });
}

function shouldExportApprovedOrdinaryNote(note: Pick<NoteRow, "title" | "trust_state" | "folder_path">) {
  if (isSingleAgentsTitle(note.title) || isLegacyCanonicalRootTitle(note.title)) return false;
  if (isBackupFolder(note.folder_path)) return false;
  return note.trust_state === "approved";
}

function mergeLegacyNotesIntoAgentsBody(existingAgentsBody: string | undefined, legacyNotes: NoteRow[]) {
  const base = existingAgentsBody?.trim() || "# AGENTS.md";
  if (base.includes(migrationMarker) || legacyNotes.length === 0) return base;

  const sections = legacyNotes
    .sort((left, right) => legacySortIndex(left.title) - legacySortIndex(right.title))
    .map((note) => [`## Migrated ${note.title}`, "", stripTopHeading(note.body_md)].join("\n").trim());

  return [base, migrationMarker, "## Migrated legacy notes", ...sections].filter(Boolean).join("\n\n");
}

function legacySortIndex(title: string) {
  const lower = title.toLowerCase();
  const index = LEGACY_CANONICAL_ROOT_TITLES.findIndex((item) => item.toLowerCase() === lower);
  return index === -1 ? 999 : index;
}

function stripTopHeading(bodyMd: string) {
  return bodyMd.trim().replace(/^#\s+[^\n]+\n+/, "").trim();
}

async function listRootCanonicalNotes(userId: string, db: SupabaseLike) {
  const rows = await checkedArray<NoteRow>(
    db
      .from("notes")
      .select("id,folder_path,title,note_type,body_md,frontmatter_json,trust_state,tags,updated_at")
      .eq("user_id", userId)
      .in("folder_path", ["", "OpenClaw"])
      .neq("trust_state", "archived")
      .neq("trust_state", "rejected")
  );

  return rows.filter((row) =>
    (row.folder_path === "" || row.folder_path === "OpenClaw") &&
    (isSingleAgentsTitle(row.title) || isLegacyCanonicalRootTitle(row.title))
  );
}

async function listActiveMemoryEntries(userId: string, db: SupabaseLike): Promise<CanonicalMemoryEntry[]> {
  const rows = await checkedArray<MemoryEntryRow>(
    db
      .from("canonical_memory_entries")
      .select("*")
      .eq("user_id", userId)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
  );

  return rows.map((row) => ({
    id: row.id,
    section: row.section as CanonicalMemoryEntry["section"],
    bodyMd: row.body_md,
    normalizedKey: row.normalized_key,
    status: row.status,
    confidence: row.confidence,
    sensitivity: row.sensitivity,
    sourceType: row.source_type,
    sourceLabel: row.source_label ?? "",
    reason: row.reason ?? "",
    createdBy: row.created_by,
    firstObservedAt: row.first_observed_at,
    lastObservedAt: row.last_observed_at,
    lastReviewedAt: row.last_reviewed_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

async function backupLegacyNote(userId: string, note: NoteRow, db: SupabaseLike) {
  const existing = await checkedMaybe<{ id: string }>(
    db
      .from("notes")
      .select("id")
      .eq("user_id", userId)
      .eq("folder_path", migrationBackupPath)
      .eq("title", note.title)
      .maybeSingle()
  );
  if (existing?.id) return;

  await checked(
    db.from("notes").insert({
      user_id: userId,
      folder_path: migrationBackupPath,
      title: note.title,
      note_type: "archive",
      body_md: [
        "<!--",
        "Backup before single AGENTS.md migration.",
        `Original title: ${note.title}`,
        `Original folder: ${note.folder_path || "OpenClaw"}`,
        `Migrated at: ${new Date().toISOString()}`,
        "-->",
        "",
        note.body_md
      ].join("\n"),
      frontmatter_json: {
        originalTitle: note.title,
        originalFolder: note.folder_path || "OpenClaw",
        migration: "single-agents-v1"
      },
      trust_state: "archived",
      tags: ["backup", "single-agents-migration"],
      created_by: "agent"
    })
  );
}

async function insertAgentsNote(userId: string, bodyMd: string, db: SupabaseLike) {
  const inserted = await checkedSingle<{ id: string }>(
    db
      .from("notes")
      .insert({
        user_id: userId,
        folder_path: "OpenClaw",
        title: SINGLE_AGENTS_TITLE,
        note_type: "skill",
        body_md: bodyMd,
        frontmatter_json: {
          owner: "agent",
          trustState: "approved",
          canonical: "single-agents"
        },
        trust_state: "approved",
        tags: ["agents", "single-agents"],
        created_by: "agent"
      })
      .select("id")
      .single()
  );
  return inserted.id;
}

async function updateAgentsNote(userId: string, noteId: string, bodyMd: string, db: SupabaseLike) {
  await checked(
    db
      .from("notes")
      .update({
        folder_path: "OpenClaw",
        title: SINGLE_AGENTS_TITLE,
        note_type: "skill",
        body_md: bodyMd,
        trust_state: "approved",
        tags: ["agents", "single-agents"],
        updated_at: new Date().toISOString()
      })
      .eq("user_id", userId)
      .eq("id", noteId)
  );
  return noteId;
}

async function ensureAgentsSettings(userId: string, noteId: string, db: SupabaseLike) {
  await checked(
    db.from("workspace_settings").upsert(
      {
        user_id: userId,
        agents_note_id: noteId,
        identity_note_id: null,
        soul_note_id: null,
        updated_at: new Date().toISOString()
      },
      { onConflict: "user_id" }
    )
  );
}

function isBackupFolder(path: string) {
  return /^OpenClaw\/_backup_/.test(path);
}

async function checked<T>(result: PromiseLike<{ data?: T | null; error?: { message?: string } | null }> | { data?: T | null; error?: { message?: string } | null }) {
  const resolved = await result;
  if (resolved.error) throw new Error(resolved.error.message ?? "Supabase request failed.");
  return resolved.data;
}

async function checkedSingle<T>(result: PromiseLike<{ data?: T | null; error?: { message?: string } | null }>) {
  const data = await checked(result);
  if (!data) throw new Error("Supabase request returned no row.");
  return data;
}

async function checkedMaybe<T>(result: PromiseLike<{ data?: T | null; error?: { message?: string } | null }>) {
  return checked(result);
}

async function checkedArray<T>(result: PromiseLike<{ data?: T[] | null; error?: { message?: string } | null }>) {
  return (await checked(result)) ?? [];
}
