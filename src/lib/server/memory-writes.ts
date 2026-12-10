import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgentMemoryWrite } from "@/lib/types";
import { isOmr003SmokeNoteArtifact } from "@/lib/smoke-artifacts";
import { SINGLE_AGENTS_TITLE, isSingleAgentsTitle } from "@/lib/single-agents";
import { createSupabaseAdmin } from "./supabase-admin";
import { applyCanonicalMemoryWrites } from "./canonical-memory";
import {
  buildExportedAgentsMarkdown,
  ensureSingleAgentsNote,
} from "./single-agents-note";

type SupabaseLike = Pick<SupabaseClient, "from">;
export type MemoryWriteServerSource = Required<
  Pick<AgentMemoryWrite, "sourceLabel" | "sourceType">
>;

type NoteRow = {
  id: string;
  folder_path: string;
  title: string;
  note_type: string;
  body_md: string;
  frontmatter_json: Record<string, unknown>;
  trust_state: string;
  tags: string[];
  updated_at: string;
};

const maxMemoryWritesPerRun = 5;
const maxMemoryWriteLength = 2400;
const secretPattern =
  /(api[\s_-]?key|secret|password|passwd|private[\s_-]?key|service[\s_-]?role|access[\s_-]?token|refresh[\s_-]?token|authorization:\s*bearer|密码|密钥|パスワード|秘密鍵|アクセストークン)/i;
const rawPrivatePayloadPattern =
  /(^|\n)(from|to|cc|bcc|subject|date|message-id|return-path|dkim-signature|list-unsubscribe):\s.+/i;
const originalEmailPayloadPattern =
  /(^|\n)(-{2,}\s*original message\s*-{2,}|on .+ wrote:)/i;
const defaultMemorySource: MemoryWriteServerSource = {
  sourceLabel: "Chat with Alba",
  sourceType: "chat",
};

export async function storeWorkingMemoryWrites(
  userId: string,
  writes: AgentMemoryWrite[] | undefined,
  now = new Date(),
  db: SupabaseLike = createSupabaseAdmin(),
  source: MemoryWriteServerSource = defaultMemorySource,
  options: { userMessage?: string; emailMessageId?: string } = {},
) {
  const validWrites = normalizeAgentMemoryWrites(writes, now, source);

  if (validWrites.length === 0) {
    return [];
  }
  const result = await applyCanonicalMemoryWrites(userId, validWrites, {
    now,
    db,
    userMessage: options.userMessage,
    emailMessageId: options.emailMessageId,
  });
  return result.entries;
}

export async function exportOpenClawMarkdownBundle(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  await ensureSingleAgentsNote(userId, db);
  const rows = await checkedArray<NoteRow>(
    db
      .from("notes")
      .select(
        "id,folder_path,title,note_type,body_md,frontmatter_json,trust_state,tags,updated_at",
      )
      .eq("user_id", userId)
      .neq("trust_state", "rejected")
      .neq("trust_state", "archived")
      .order("updated_at", { ascending: false }),
  );

  const agentsNote = rows.find(
    (row) =>
      isSingleAgentsTitle(row.title) &&
      (row.folder_path === "" || row.folder_path === "OpenClaw"),
  );
  const agentsBody = await buildExportedAgentsMarkdown(
    userId,
    agentsNote?.body_md,
    db,
  );
  const workingMemoryFiles = rows
    .filter(isRetrievableWorkingMemoryRow)
    .map((row) => ({
      path: openClawMarkdownExportPath(row),
      bodyMd: withFrontmatter(row),
      trustState: row.trust_state,
    }));

  return [
    {
      path: SINGLE_AGENTS_TITLE,
      bodyMd: agentsBody,
      trustState: agentsNote?.trust_state ?? "approved",
    },
    ...workingMemoryFiles,
  ];
}

export function normalizeAgentMemoryWrites(
  writes: AgentMemoryWrite[] | undefined,
  now: Date,
  source: MemoryWriteServerSource = defaultMemorySource,
): (Required<
  Pick<
    AgentMemoryWrite,
    "bodyMd" | "evidenceQuote" | "sourceLabel" | "sourceType" | "capturedAt"
  >
> &
  Pick<AgentMemoryWrite, "title">)[] {
  return (writes ?? [])
    .slice(0, maxMemoryWritesPerRun)
    .map((write) => ({
      ...(write.title?.trim()
        ? { title: write.title.trim().slice(0, 120) }
        : {}),
      bodyMd: write.bodyMd.trim().slice(0, maxMemoryWriteLength),
      evidenceQuote:
        write.evidenceQuote?.trim().slice(0, maxMemoryWriteLength) ?? "",
      sourceLabel: source.sourceLabel,
      sourceType: source.sourceType,
      capturedAt: now.toISOString(),
    }))
    .filter(
      (write) => write.bodyMd.length > 0 && !secretPattern.test(write.bodyMd),
    );
}

export function openClawMarkdownExportPath(
  row: Pick<NoteRow, "folder_path" | "title" | "note_type">,
) {
  if (isSingleAgentsRootFile(row)) {
    return safePathSegment(row.title);
  }

  if (
    row.note_type === "memory" &&
    /^Memory\/Daily\/\d{4}\/\d{2}$/.test(row.folder_path)
  ) {
    const [, , year, month] = row.folder_path.split("/");
    return `memory/working/${safePathSegment(year)}/${safePathSegment(month)}/${safePathSegment(row.title)}`;
  }

  const safeFolder = row.folder_path
    .split("/")
    .filter(Boolean)
    .map(safePathSegment)
    .join("/");
  const title = row.title.endsWith(".md") ? row.title : `${row.title}.md`;
  const safeTitle = safePathSegment(title);
  return safeFolder ? `${safeFolder}/${safeTitle}` : safeTitle;
}

function isSingleAgentsRootFile(row: Pick<NoteRow, "folder_path" | "title">) {
  return (
    isSingleAgentsTitle(row.title) &&
    (row.folder_path === "" || row.folder_path === "OpenClaw")
  );
}

function isRetrievableWorkingMemoryRow(row: NoteRow) {
  if (isOmr003SmokeNoteArtifact(row)) return false;
  if (isSingleAgentsRootFile(row)) return false;
  if (row.note_type !== "memory") return false;
  if (row.trust_state !== "working") return false;
  if (!/^Memory\/Daily\/\d{4}\/\d{2}$/.test(row.folder_path)) return false;
  const body = row.body_md ?? "";
  if (secretPattern.test(body)) return false;
  if (rawPrivatePayloadPattern.test(body)) return false;
  if (originalEmailPayloadPattern.test(body)) return false;
  return true;
}

function withFrontmatter(row: NoteRow) {
  return [
    "---",
    `title: ${JSON.stringify(row.title)}`,
    `noteType: ${JSON.stringify(row.note_type)}`,
    `trustState: ${JSON.stringify(row.trust_state)}`,
    `updatedAt: ${JSON.stringify(row.updated_at)}`,
    `tags: [${row.tags.map((tag) => JSON.stringify(tag)).join(", ")}]`,
    "---",
    "",
    row.body_md,
  ].join("\n");
}

function safePathSegment(segment: string) {
  return segment
    .replace(/[\\:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

async function checked<T>(
  query: PromiseLike<{ data: T | null; error: { message: string } | null }>,
) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function checkedArray<T>(
  query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  return (await checked(query)) ?? [];
}
