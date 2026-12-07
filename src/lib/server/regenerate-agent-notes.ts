import { randomUUID } from "node:crypto";
import { isSingleAgentsTitle, SINGLE_AGENTS_TITLE } from "@/lib/single-agents";
import type { Database } from "@/lib/supabase/database.types";
import type { AppLocale } from "@/lib/preferences";
import type { SupabaseClient } from "@supabase/supabase-js";

type SupabaseLike = Pick<SupabaseClient, "from">;
type NoteRow = Database["public"]["Tables"]["notes"]["Row"];
type SettingsRow = Database["public"]["Tables"]["workspace_settings"]["Row"];

export type CanonicalNote = {
  id: string;
  title: string;
  bodyMd: string;
  folderPath: string;
  updatedAt?: string;
};

export type CanonicalBackupFolder = {
  backupPath: string;
  backupTimestamp?: string;
  noteCount: number;
  titles: string[];
  updatedAt?: string;
};

export async function listCanonicalNotesForUser(
  userId: string,
  db: SupabaseLike
): Promise<CanonicalNote[]> {
  const result = await db
    .from("notes")
    .select("id, title, body_md, folder_path")
    .eq("user_id", userId);

  const rows = (result as { data: Array<{ id: string; title: string; body_md: string; folder_path: string | null }> | null }).data ?? [];

  return rows
    .filter((row) => isSingleAgentsTitle(row.title))
    .filter((row) => !isBackupFolderPath(row.folder_path ?? ""))
    .map((row) => ({
      id: row.id,
      title: row.title,
      bodyMd: row.body_md,
      folderPath: row.folder_path ?? "OpenClaw"
    }));
}

export type CreateBackupNoteInput = {
  userId: string;
  title: string;
  originalBody: string;
  originalFolder: string;
  backupPath: string;
  backupTimestamp: string;
  sourceLocale?: AppLocale;
  targetLocale?: AppLocale;
  reason?: string;
  db: SupabaseLike;
};

export type BackupNoteRecord = {
  id: string;
  folderPath: string;
};

/**
 * Stores a backup of an existing canonical note in a per-regeneration folder
 * under `OpenClaw/_backup_<ISO-timestamp>/`. The backup body is prefixed with
 * a metadata header so the user can see where and when the original came from.
 */
export async function createBackupNote(input: CreateBackupNoteInput): Promise<BackupNoteRecord> {
  const header = [
    "<!--",
    input.reason ?? `Backup of original canonical note before regeneration.`,
    `Original title: ${input.title}`,
    input.sourceLocale && input.targetLocale ? `Source locale: ${input.sourceLocale} -> Target locale: ${input.targetLocale}` : "",
    `Regenerated at: ${input.backupTimestamp}`,
    `Original folder: ${input.originalFolder}`,
    "-->"
  ].filter(Boolean).join("\n");
  const body = `${header}\n\n${input.originalBody}`;

  // Archived notes retain the backup path; Notes folder entries are unnecessary.
  const noteRow = {
    user_id: input.userId,
    folder_path: input.backupPath,
    title: input.title,
    body_md: body,
    note_type: "archive",
    frontmatter_json: {
      originalTitle: input.title,
      originalFolder: input.originalFolder,
      backupTimestamp: input.backupTimestamp
    },
    trust_state: "archived",
    tags: ["backup", "pre-regeneration", input.sourceLocale, input.targetLocale].filter(Boolean),
    created_by: "agent"
  };

  const inserted = await (input.db
    .from("notes")
    .insert(noteRow)
    .select("id")
    .single() as unknown as { data: { id: string } | null });

  if (!inserted?.data?.id) {
    throw new Error(`Failed to insert backup note for ${input.title}`);
  }

  return { id: inserted.data.id, folderPath: input.backupPath };
}

export function buildRegenerationBackupPath(timestamp: Date = new Date()): string {
  const iso = timestamp.toISOString().replace(/[:.]/g, "-");
  return `OpenClaw/_backup_${iso}`;
}

export async function listCanonicalBackupFoldersForUser(
  userId: string,
  db: SupabaseLike
): Promise<CanonicalBackupFolder[]> {
  const rows = await checked<Pick<NoteRow, "title" | "folder_path" | "updated_at">[]>(
    db.from("notes")
      .select("title, folder_path, updated_at")
      .eq("user_id", userId)
      .eq("trust_state", "archived")
      .ilike("title", SINGLE_AGENTS_TITLE)
  ) ?? [];
  const grouped = new Map<string, CanonicalBackupFolder>();

  for (const row of rows) {
    const folderPath = row.folder_path ?? "";
    if (!isBackupFolderPath(folderPath)) {
      continue;
    }
    const existing: CanonicalBackupFolder = grouped.get(folderPath) ?? {
      backupPath: folderPath,
      backupTimestamp: backupTimestampFromPath(folderPath),
      noteCount: 0,
      titles: [],
      updatedAt: row.updated_at ?? undefined
    };
    existing.noteCount += 1;
    existing.titles.push(row.title);
    if (row.updated_at && (!existing.updatedAt || row.updated_at > existing.updatedAt)) {
      existing.updatedAt = row.updated_at;
    }
    grouped.set(folderPath, existing);
  }

  return [...grouped.values()]
    .filter((folder) => folder.noteCount === 1)
    .sort((a, b) => (b.updatedAt ?? b.backupPath).localeCompare(a.updatedAt ?? a.backupPath));
}

export async function restoreCanonicalBackupFolder(
  userId: string,
  backupPath: string,
  db: SupabaseLike
) {
  if (!isBackupFolderPath(backupPath)) {
    throw new Error("Invalid canonical backup folder.");
  }

  const backup = await checked<Pick<NoteRow, "body_md">>(
    db.from("notes")
      .select("body_md")
      .eq("user_id", userId)
      .eq("folder_path", backupPath)
      .eq("trust_state", "archived")
      .ilike("title", SINGLE_AGENTS_TITLE)
      .maybeSingle()
  );
  if (!backup) throw new Error("This backup has no manager note.");

  const settings = await checked<Pick<SettingsRow, "agents_note_id">>(
    db.from("workspace_settings").select("agents_note_id").eq("user_id", userId).maybeSingle()
  );
  if (!settings?.agents_note_id) throw new Error("The current manager note could not be found.");

  const current = await checked<Pick<NoteRow, "id" | "title" | "body_md" | "folder_path" | "trust_state" | "updated_at">>(
    db.from("notes")
      .select("id, title, body_md, folder_path, trust_state, updated_at")
      .eq("user_id", userId)
      .eq("id", settings.agents_note_id)
      .maybeSingle()
  );
  if (!current || !isSingleAgentsTitle(current.title) ||
      (current.folder_path !== "" && current.folder_path !== "OpenClaw") ||
      current.trust_state === "archived" || current.trust_state === "rejected") {
    throw new Error("The current manager note could not be found.");
  }

  const now = new Date();
  const backupTimestamp = now.toISOString();
  const preRestoreBackupPath = buildRegenerationBackupPath(now) + "_" + randomUUID();
  await createBackupNote({
    userId,
    title: SINGLE_AGENTS_TITLE,
    originalBody: current.body_md,
    originalFolder: current.folder_path,
    backupPath: preRestoreBackupPath,
    backupTimestamp,
    reason: "Backup of the manager note before restoring an earlier version.",
    db
  });

  const bodyMd = stripBackupMetadataHeader(backup.body_md);
  const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString();
  const updated = await checked<Pick<NoteRow, "id" | "body_md" | "updated_at">>(
    db.from("notes")
      .update({ body_md: bodyMd, updated_at: updatedAt })
      .eq("user_id", userId)
      .eq("id", current.id)
      .eq("updated_at", current.updated_at)
      .select("id, body_md, updated_at")
      .maybeSingle()
  );
  if (!updated) throw new Error("The manager note changed during recovery. Try again.");

  return {
    backupPath,
    preRestoreBackupPath,
    restoredTitles: [current.title],
    restoredNote: { id: updated.id, bodyMd: updated.body_md, updatedAt: updated.updated_at }
  };
}

function isBackupFolderPath(path: string) {
  return /^OpenClaw\/_backup_[^/]+$/.test(path);
}

function backupTimestampFromPath(path: string) {
  const match = /^OpenClaw\/_backup_(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:_|$)/.exec(path);
  if (match) return `${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`;
}

export function stripBackupMetadataHeader(bodyMd: string) {
  return bodyMd.replace(/^<!--[\s\S]*?-->\s*/, "");
}

async function checked<T>(result: PromiseLike<{ data?: T | null; error?: { message?: string } | null }> | { data?: T | null; error?: { message?: string } | null }) {
  const resolved = await result;
  if (resolved.error) {
    throw new Error(resolved.error.message ?? "Supabase request failed.");
  }
  return resolved.data;
}
