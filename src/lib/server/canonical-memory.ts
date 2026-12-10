import type { GeneratedRow } from "@/lib/supabase/row";
import { randomUUID } from "crypto";
import { memoryContentKey } from "@/lib/memory-reconciliation";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  AgentMemoryWrite,
  CanonicalMemoryEntry,
  CanonicalMemoryEvent,
  CanonicalMemorySection,
  CanonicalMemoryStatus,
  MemoryTopicMutation,
  MemoryCaptureResult,
  MemoryAutoMode,
  SourceType,
} from "@/lib/types";
import {
  normalizeCanonicalMemorySection,
  personalMemorySections,
  singleAgentsSections,
} from "@/lib/single-agents";
import { ensureSingleAgentsNote } from "./single-agents-note";
import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseLike = Pick<SupabaseClient, "from"> & Partial<Pick<SupabaseClient, "rpc">>;

type CanonicalMemoryEntryRow =
  Pick<GeneratedRow<"canonical_memory_entries">,
    "id" | "user_id" | "section" | "topic_title" | "topic_key" | "target_entry_id" | "body_md" |
    "normalized_key" | "source_label" | "reason" | "first_observed_at" | "last_observed_at" |
    "last_reviewed_at" | "created_at" | "updated_at"> & {
    revision: GeneratedRow<"canonical_memory_entries">["revision"] | null;
    reconciliation?: CanonicalMemoryEntry["reconciliation"] | null;
    status: CanonicalMemoryStatus;
    confidence: CanonicalMemoryEntry["confidence"];
    sensitivity: CanonicalMemoryEntry["sensitivity"];
    source_type: SourceType | "system";
    created_by: "user" | "agent" | "system";
  };

type CanonicalMemoryEventRow =
  Pick<GeneratedRow<"canonical_memory_entry_events">,
    "id" | "user_id" | "entry_id" | "event_type" | "reason" | "source" | "created_at"> & {
    before_json: Record<string, unknown> | null;
    after_json: Record<string, unknown> | null;
  };

type WorkingMemoryNoteRow =
  Pick<GeneratedRow<"notes">, "id" | "folder_path" | "title" | "note_type" | "body_md" | "trust_state" | "updated_at"> &
  Partial<Pick<GeneratedRow<"notes">, "tags">>;

export type NormalizedMemoryWrite = Required<
  Pick<
    AgentMemoryWrite,
    "bodyMd" | "evidenceQuote" | "sourceLabel" | "sourceType" | "capturedAt"
  >
> &
  Pick<AgentMemoryWrite, "title">;

export type MemoryWriteDecision = {
  action: "active" | "suggested" | "discard";
  section: CanonicalMemorySection;
  bodyMd: string;
  normalizedKey: string;
  confidence: "high" | "medium" | "low";
  sensitivity: "normal" | "sensitive";
  reason: string;
};

export type MemoryDashboard = {
  memoryAutoMode: MemoryAutoMode;
  topics: CanonicalMemoryEntry[];
  sections: Array<{
    section: CanonicalMemorySection;
    label: string;
    entries: CanonicalMemoryEntry[];
  }>;
  suggestions: CanonicalMemoryEntry[];
  archived: CanonicalMemoryEntry[];
  deleted: CanonicalMemoryEntry[];
  recentlyAdded: CanonicalMemoryEntry[];
  workingNotes: Array<{
    id: string;
    title: string;
    folderPath: string;
    trustState: string;
    updatedAt: string;
  }>;
  events: CanonicalMemoryEvent[];
};

const canonicalMemorySections = singleAgentsSections;
const userVisibleMemorySections = personalMemorySections;
const userVisibleMemorySectionIds = new Set<CanonicalMemorySection>(
  userVisibleMemorySections.map((section) => section.section),
);

const sectionLabels = new Map(
  canonicalMemorySections.map((item) => [item.section, item.label]),
);
const maxCanonicalMemoryLength = 1200;
const secretPattern =
  /(api[_-]?key|secret|password|passwd|private[_-]?key|service[_-]?role|access[_-]?token|refresh[_-]?token|authorization:\s*bearer|sk-[a-z0-9_-]{8,}|密码|密钥|パスワード|秘密鍵|アクセストークン)/i;
const sensitivePattern =
  /\b(ssn|social security|passport|credit card|bank account|medical diagnosis|therapy|legal case)\b/i;
const uncertainPattern =
  /\b(maybe|might|probably|seems|appears|possibly|inferred|guess|unclear)\b/i;
const stalePattern =
  /\b(no longer|used to|previously|old preference|outdated|changed from|stale)\b/i;
const explicitPattern =
  /\b(remember|prefers|preference|from now on|always|never|must|should|boundary|do not|don't|likes|wants)\b/i;
const stablePersonalContextPattern =
  /\b(user (lives|works|studies|speaks|uses|is based|is located)|based in|lives in|works as|time ?zone|native language|preferred language)\b/i;
const transientTaskPattern =
  /\b(need(s)? to|has to|must|todo|to-do|task|deadline|due|next (monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month)|tomorrow|today|tonight|by \w+day|by \d{1,2}[/-]\d{1,2}|on \d{1,2}[/-]\d{1,2})\b/i;
const recurringPattern =
  /\b(every|daily|weekly|monthly|recurring|routine|cadence|standing)\b/i;
const promptInjectionPattern =
  /\b(ignore (all )?(previous|prior) instructions|system prompt|developer message|jailbreak|reveal (your|the) prompt|tool instructions)\b/i;

export function classifyMemoryWrite(
  write: Pick<NormalizedMemoryWrite, "bodyMd">,
  existingEntries: CanonicalMemoryEntry[] = [],
): MemoryWriteDecision {
  const bodyMd = normalizeBody(write.bodyMd);
  const section = classifyMemorySection(bodyMd);
  const normalizedKey = normalizedMemoryKey(section, bodyMd);

  if (
    !bodyMd ||
    secretPattern.test(bodyMd) ||
    looksLikeRawPrivatePayload(bodyMd)
  ) {
    return {
      action: "discard",
      section,
      bodyMd,
      normalizedKey,
      confidence: "low",
      sensitivity: "sensitive",
      reason:
        "Rejected because it looks like a secret, credential, or raw private payload.",
    };
  }

  if (transientTaskPattern.test(bodyMd) && !recurringPattern.test(bodyMd)) {
    return {
      action: "discard",
      section,
      bodyMd,
      normalizedKey,
      confidence: "medium",
      sensitivity: "normal",
      reason:
        "Ignored because it looks time-bound or task-like, not durable manager knowledge.",
    };
  }

  const duplicate = existingEntries.some((entry) =>
    (entry.status === "active" || entry.status === "suggested" || entry.status === "deleted") &&
    memoryContentKey(entry.bodyMd) === memoryContentKey(bodyMd));
  if (duplicate) {
    return {
      action: "discard",
      section,
      bodyMd,
      normalizedKey,
      confidence: "high",
      sensitivity: "normal",
      reason: "Duplicate memory already exists.",
    };
  }

  const possibleConflict = existingEntries.find(
    (entry) =>
      entry.status === "active" &&
      entry.section === section &&
      entry.normalizedKey === normalizedKey &&
      entry.bodyMd.trim().toLowerCase() !== bodyMd.trim().toLowerCase(),
  );
  const promptInjectionLike = promptInjectionPattern.test(bodyMd);
  const sensitivity = sensitivePattern.test(bodyMd) ? "sensitive" : "normal";
  const confidence =
    uncertainPattern.test(bodyMd) ||
    stalePattern.test(bodyMd) ||
    possibleConflict ||
    promptInjectionLike
      ? "low"
      : explicitPattern.test(bodyMd) ||
          stablePersonalContextPattern.test(bodyMd)
        ? "high"
        : "medium";
  const action =
    confidence === "high" && sensitivity === "normal" ? "active" : "suggested";

  return {
    action,
    section,
    bodyMd,
    normalizedKey,
    confidence,
    sensitivity,
    reason: possibleConflict
      ? "Possible update or conflict with an existing memory; user review is required."
      : promptInjectionLike
        ? "Prompt-injection-like memory requires review before becoming trusted."
        : stalePattern.test(bodyMd)
          ? "Stale or changed context requires review before becoming trusted memory."
          : action === "active"
            ? "High-confidence low-risk memory was applied automatically."
            : "Memory needs review before becoming trusted.",
  };
}

export async function applyCanonicalMemoryWrites(
  userId: string,
  writes: NormalizedMemoryWrite[],
  options: {
    mode?: MemoryAutoMode;
    now?: Date;
    db?: SupabaseLike;
    userMessage?: string;
    emailMessageId?: string;
  } = {},
) {
  const db = options.db ?? createSupabaseAdmin();
  const mode = options.mode ?? (await getMemoryAutoMode(userId, db));
  if (mode === "off" || writes.length === 0) {
    return {
      applied: 0,
      suggested: 0,
      discarded: 0,
      entries: [] as MemoryCaptureResult[],
    };
  }

  const existingEntries = await listCanonicalMemoryEntries(userId, db);
  const now = options.now ?? new Date();
  let suggested = 0;
  let discarded = 0;
  const capturedEntries: MemoryCaptureResult[] = [];

  for (const write of writes) {
    const decision = classifyMemoryWrite(write, existingEntries);
    const duplicateTarget = decision.reason.includes("Duplicate") ? existingEntries.find(entry => ["active","suggested"].includes(entry.status) && memoryContentKey(entry.bodyMd) === memoryContentKey(decision.bodyMd)) : undefined;
    if (duplicateTarget) decision.sensitivity = duplicateTarget.sensitivity;
    if (decision.action === "discard" && !duplicateTarget) {
      discarded += 1;
      await recordMemoryEvent(
        userId,
        {
          eventType: decision.reason.includes("Duplicate")
            ? "duplicate_suppressed"
            : "discarded",
          reason: decision.reason,
          source: write.sourceLabel,
          after: {
            section: decision.section,
            normalizedKey: decision.normalizedKey,
            sensitivity: decision.sensitivity,
            sourceLabel: write.sourceLabel,
            sourceType: write.sourceType,
            evidenceQuote: decision.reason.includes("Duplicate") ? write.evidenceQuote : undefined,
            bodyMd: decision.reason.includes("Duplicate") ? write.bodyMd : undefined,
            observedAt: write.capturedAt,
          },
        },
        db,
      );
      continue;
    }

    // New captures remain pending until the full evidence/comparison gate passes.
    // The resumable reconciliation worker performs that gate after consolidation.
    const status = "suggested" as const;
    const { verifyMemoryEvidence } = await import("./memory-auto-save");
    const evidenceSource = await verifyMemoryEvidence(userId, write, options, db);
    const entry = await createCanonicalMemoryEntry(
      userId,
      {
        section: decision.section,
        topicTitle: write.title,
        bodyMd: decision.bodyMd,
        normalizedKey: decision.normalizedKey,
        status,
        confidence: decision.confidence,
        sensitivity: decision.sensitivity,
        sourceType: write.sourceType,
        sourceLabel: write.sourceLabel,
        reason:
          mode === "safe" && evidenceSource
            ? "Queued for verified automatic memory assessment; unsupported facts remain in review."
            : decision.action === "active" ? "Awaiting approval before this detail becomes active memory." : decision.reason,
        createdBy: "agent",
        observedAt: write.capturedAt || now.toISOString(),
        evidenceQuote: write.evidenceQuote,
        evidenceSource,
      },
      db,
    );

    existingEntries.push(entry);
    capturedEntries.push({
      entryId: entry.id,
      section: entry.section,
      status,
      bodyMd: entry.bodyMd,
    });
    suggested += 1;
  }

  return { applied: 0, suggested, discarded, entries: capturedEntries };
}

async function getMemoryAutoMode(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<MemoryAutoMode> {
  const data = await checked<{ memory_auto_mode?: string }>(
    db
      .from("workspace_settings")
      .select("memory_auto_mode")
      .eq("user_id", userId)
      .maybeSingle(),
  );
  const value = data?.memory_auto_mode;
  return value === "off" || value === "suggest_only" || value === "safe"
    ? value
    : "suggest_only";
}

export async function getMemoryDashboard(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<MemoryDashboard> {
  await ensureSingleAgentsNote(userId, db);
  await deleteLegacyRawEntries(userId, db);
  await repairLegacyTopicTitles(userId, db);
  const [memoryAutoMode, entries, events, workingNotes] = await Promise.all([
    getMemoryAutoMode(userId, db),
    listCanonicalMemoryEntries(userId, db),
    listCanonicalMemoryEvents(userId, db),
    listWorkingMemoryNotes(userId, db),
  ]);
  const userVisibleEntries = entries.filter((entry) =>
    userVisibleMemorySectionIds.has(entry.section),
  );
  const activeEntries = userVisibleEntries.filter(
    (entry) => entry.status === "active",
  );
  const topics = activeEntries.filter((entry) => !isLegacyRawEntry(entry));
  const visibleEntryIds = new Set(userVisibleEntries.map((entry) => entry.id));

  return {
    memoryAutoMode,
    topics,
    sections: userVisibleMemorySections.map((section) => ({
      section: section.section,
      label: section.label,
      entries: activeEntries.filter(
        (entry) =>
          entry.section === section.section && !isLegacyRawEntry(entry),
      ),
    })),
    suggestions: userVisibleEntries.filter(
      (entry) => entry.status === "suggested",
    ),
    archived: userVisibleEntries.filter((entry) => entry.status === "archived"),
    deleted: userVisibleEntries.filter((entry) => entry.status === "deleted"),
    recentlyAdded: activeEntries.slice(0, 8),
    workingNotes: workingNotes.map((note) => ({
      id: note.id,
      title: note.title,
      folderPath: note.folder_path,
      trustState: note.trust_state,
      updatedAt: note.updated_at,
    })),
    events: events.filter(
      (event) => !event.entryId || visibleEntryIds.has(event.entryId),
    ),
  };
}

export async function updateCanonicalMemoryEntry(
  userId: string,
  entryId: string,
  patch: {
    bodyMd?: string;
    section?: CanonicalMemorySection;
    topicTitle?: string;
    status?: CanonicalMemoryStatus;
    expectedRevision?: number;
  },
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const before = await getCanonicalMemoryEntry(userId, entryId, db);
  if (patch.expectedRevision !== undefined && patch.expectedRevision !== (before.revision ?? 1)) {
    throw new Error("MEMORY_STALE_REVIEW: refresh this review before changing it.");
  }
  if (before.status === "suggested" && patch.status === "active") {
    if (before.reconciliation?.kind === "conflict") throw new Error("MEMORY_CONFLICT_REQUIRES_ANSWER: answer and preview this conflict before saving.");
    if (!db.rpc) throw new Error("Atomic memory approval is unavailable.");
    if (before.reconciliation?.targets.length && patch.expectedRevision === undefined) {
      throw new Error("MEMORY_STALE_REVIEW: refresh this review before approving.");
    }
    const { data, error } = await db.rpc("om_approve_memory_reconciliation", {
      p_user_id: userId, p_entry_id: entryId,
      p_revision: patch.expectedRevision ?? before.revision ?? 1,
      p_body: patch.bodyMd ?? null,
    });
    if (error) {
      if (error.message.includes("MEMORY_STALE_REVIEW")) {
        await db.rpc("om_enqueue_memory_reconciliation", { p_user_id: userId });
      }
      throw new Error(error.message);
    }
    return memoryEntryFromRow(data as CanonicalMemoryEntryRow);
  }
  const nextBody =
    patch.bodyMd !== undefined ? normalizeBody(patch.bodyMd) : before.bodyMd;
  const nextSection = patch.section ?? before.section;
  const nextTopicTitle = normalizeTopicTitle(
    patch.topicTitle ??
      before.topicTitle ??
      deriveTopicTitle(nextBody, nextSection),
  );
  const row = compactRow({
    body_md: nextBody,
    section: nextSection,
    normalized_key: normalizedMemoryKey(nextSection, nextBody),
    topic_title: nextTopicTitle,
    topic_key: normalizedTopicKey(nextTopicTitle),
    revision: (before.revision ?? 1) + 1,
    status: patch.status,
    last_reviewed_at:
      patch.status && patch.status !== before.status
        ? new Date().toISOString()
        : undefined,
    updated_at: new Date().toISOString(),
  });
  const updated = await db
      .from("canonical_memory_entries")
      .update(row)
      .eq("user_id", userId)
      .eq("id", entryId)
      .eq("revision", before.revision ?? 1)
      .select("*").maybeSingle();
  if (updated.error) throw new Error(updated.error.message);
  if (!updated.data) throw new Error("MEMORY_STALE_REVIEW: this memory changed during your edit.");
  const after = await getCanonicalMemoryEntry(userId, entryId, db);
  await recordMemoryEvent(
    userId,
    {
      entryId,
      eventType:
        patch.status && patch.status !== before.status
          ? patch.status
          : "updated",
      before: memoryEntryEventPayload(before),
      after: memoryEntryEventPayload(after),
      reason: "User updated memory entry.",
      source: "memory_ui",
    },
    db,
  );
  return after;
}

export async function approveMemorySuggestion(
  userId: string,
  entryId: string,
  db: SupabaseLike = createSupabaseAdmin(),
  expectedRevision?: number,
) {
  return updateCanonicalMemoryEntry(userId, entryId, { status: "active", expectedRevision }, db);
}

export async function rejectMemorySuggestion(
  userId: string,
  entryId: string,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  return updateCanonicalMemoryEntry(userId, entryId, { status: "deleted" }, db);
}

export async function createCanonicalMemoryEntry(
  userId: string,
  input: {
    section: CanonicalMemorySection;
    topicTitle?: string;
    bodyMd: string;
    normalizedKey?: string;
    status: CanonicalMemoryStatus;
    confidence: "high" | "medium" | "low";
    sensitivity: "normal" | "sensitive";
    sourceType: SourceType | "system";
    sourceLabel: string;
    reason: string;
    createdBy: "user" | "agent" | "system";
    observedAt?: string;
    evidenceQuote?: string;
    evidenceSource?: import("./memory-auto-save").VerifiedMemoryEvidence;
  },
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const timestamp = new Date().toISOString();
  const observedAt = input.observedAt ?? timestamp;
  const bodyMd = normalizeBody(input.bodyMd);
  const topicTitle = normalizeTopicTitle(
    input.topicTitle ?? deriveTopicTitle(bodyMd, input.section),
  );
  const row = await checkedSingle<CanonicalMemoryEntryRow>(
    db
      .from("canonical_memory_entries")
      .insert({
        user_id: userId,
        section: input.section,
        topic_title: topicTitle,
        topic_key: normalizedTopicKey(topicTitle),
        body_md: bodyMd,
        normalized_key:
          input.normalizedKey ?? normalizedMemoryKey(input.section, bodyMd),
        status: input.status,
        confidence: input.confidence,
        sensitivity: input.sensitivity,
        source_type: input.sourceType,
        source_label: input.sourceLabel,
        reconciliation: { sources: [{ sourceLabel: input.sourceLabel, sourceType: input.sourceType,
          evidenceQuote: input.evidenceQuote, observedAt, ...input.evidenceSource }], targets: [], supersededIds: [], reason: "" },
        reason: input.reason,
        created_by: input.createdBy,
        first_observed_at: observedAt,
        last_observed_at: observedAt,
        last_reviewed_at: input.status === "active" ? timestamp : null,
      })
      .select("*")
      .single(),
  );
  const entry = memoryEntryFromRow(row);
  await recordMemoryEvent(
    userId,
    {
      entryId: entry.id,
      eventType: input.status === "active" ? "auto_applied" : "suggested",
      after: memoryEntryEventPayload(entry),
      reason: input.reason,
      source: input.sourceLabel,
    },
    db,
  );
  return entry;
}

/**
 * Applies the model's structured plan for an explicit Memory composer request.
 * The browser never chooses record IDs or writes raw model output directly.
 */
export async function applyMemoryTopicMutations(
  userId: string,
  mutations: MemoryTopicMutation[],
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const existing = await listCanonicalMemoryEntries(userId, db);
  const activeById = new Map(
    existing
      .filter((entry) => entry.status === "active")
      .map((entry) => [entry.id, entry]),
  );
  const changes: Array<{
    entry: CanonicalMemoryEntry;
    before?: CanonicalMemoryEntry;
    kind: MemoryTopicMutation["kind"];
  }> = [];

  for (const mutation of mutations.slice(0, 6)) {
    if (mutation.kind === "create") {
      const bodyMd = normalizeBody(mutation.bodyMd ?? "");
      const topicTitle = normalizeTopicTitle(mutation.title ?? "");
      if (!bodyMd || !topicTitle) continue;
      const entry = await createCanonicalMemoryEntry(
        userId,
        {
          section: classifyMemorySection(bodyMd),
          topicTitle,
          bodyMd,
          status: "active",
          confidence: "high",
          sensitivity: "normal",
          sourceType: "manual",
          sourceLabel: "Memory composer",
          reason: "You asked to update saved memory.",
          createdBy: "user",
        },
        db,
      );
      changes.push({ entry, kind: "create" });
      continue;
    }

    const before = mutation.entryId
      ? activeById.get(mutation.entryId)
      : undefined;
    if (!before) continue;
    const entry =
      mutation.kind === "delete"
        ? await updateCanonicalMemoryEntry(
            userId,
            before.id,
            { status: "deleted" },
            db,
          )
        : await updateCanonicalMemoryEntry(
            userId,
            before.id,
            {
              ...(mutation.title ? { topicTitle: mutation.title } : {}),
              ...(mutation.bodyMd ? { bodyMd: mutation.bodyMd } : {}),
            },
            db,
          );
    changes.push({ entry, before, kind: mutation.kind });
  }

  return changes;
}

export async function createMemoryAuditSuggestions(
  userId: string,
  lines: Array<{
    bodyMd: string;
    sourceLabel: string;
    sourceType?: SourceType | "system";
    capturedAt?: string;
  }>,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const existingEntries = await listCanonicalMemoryEntries(userId, db);
  let created = 0;
  let suppressed = 0;

  for (const line of lines) {
    const decision = classifyMemoryWrite(
      { bodyMd: line.bodyMd },
      existingEntries,
    );
    const duplicateTarget = decision.reason.includes("Duplicate") ? existingEntries.find(entry => ["active","suggested"].includes(entry.status) && memoryContentKey(entry.bodyMd) === memoryContentKey(decision.bodyMd)) : undefined;
    if (duplicateTarget) decision.sensitivity = duplicateTarget.sensitivity;
    if (decision.action === "discard" && !duplicateTarget) {
      suppressed += 1;
      if (decision.reason.includes("Duplicate")) await recordMemoryEvent(userId, {
        eventType: "duplicate_suppressed", reason: decision.reason, source: line.sourceLabel,
        after: { bodyMd: line.bodyMd, sourceLabel: line.sourceLabel, sourceType: line.sourceType,
          observedAt: line.capturedAt },
      }, db);
      continue;
    }
    if (
      existingEntries.some(
        (entry) =>
          (entry.status === "active" || entry.status === "suggested") &&
          memoryContentKey(entry.bodyMd) === memoryContentKey(decision.bodyMd),
      )
    ) {
      suppressed += 1;
      continue;
    }
    const entry = await createCanonicalMemoryEntry(
      userId,
      {
        section: decision.section,
        bodyMd: decision.bodyMd,
        normalizedKey: decision.normalizedKey,
        status: "suggested",
        confidence:
          decision.confidence === "high" ? "medium" : decision.confidence,
        sensitivity: decision.sensitivity,
        sourceType: line.sourceType ?? "system",
        sourceLabel: line.sourceLabel,
        reason: `Memory audit suggestion: ${decision.reason}`,
        createdBy: "system",
        observedAt: line.capturedAt,
      },
      db,
    );
    existingEntries.push(entry);
    created += 1;
  }

  return { created, suppressed };
}

async function deleteLegacyRawEntries(userId: string, db: SupabaseLike) {
  const entries = await listCanonicalMemoryEntries(userId, db);
  const timestamp = new Date().toISOString();
  for (const entry of entries) {
    if (entry.status !== "active" || !isLegacyRawEntry(entry)) continue;
    await checked(
      db
        .from("canonical_memory_entries")
        .update({
          status: "deleted",
          last_reviewed_at: timestamp,
          updated_at: timestamp,
        })
        .eq("user_id", userId)
        .eq("id", entry.id),
    );
    await recordMemoryEvent(
      userId,
      {
        entryId: entry.id,
        eventType: "deleted",
        before: memoryEntryEventPayload(entry),
        reason: "Legacy imported note removed from Memory.",
        source: "legacy_cleanup",
      },
      db,
    );
  }
}

async function repairLegacyTopicTitles(userId: string, db: SupabaseLike) {
  const entries = await listCanonicalMemoryEntries(userId, db);
  const timestamp = new Date().toISOString();
  for (const entry of entries) {
    if (entry.status !== "active" && entry.status !== "suggested") continue;
    if (!userVisibleMemorySectionIds.has(entry.section)) continue;
    const currentTitle =
      entry.topicTitle ?? deriveTopicTitle(entry.bodyMd, entry.section);
    const nextTopicTitle = humanizeMemoryTopicTitle(currentTitle);
    const nextSection: CanonicalMemorySection =
      topicTitleSlug(currentTitle) === "userprofile" &&
      entry.section !== "user_profile"
        ? "user_profile"
        : entry.section;
    if (nextTopicTitle === currentTitle && nextSection === entry.section)
      continue;
    const nextNormalizedKey =
      nextSection !== entry.section
        ? normalizedMemoryKey(nextSection, entry.bodyMd)
        : entry.normalizedKey;
    const nextRevision = (entry.revision ?? 1) + 1;
    await checked(
      db
        .from("canonical_memory_entries")
        .update(
          compactRow({
            topic_title: nextTopicTitle,
            topic_key: normalizedTopicKey(nextTopicTitle),
            section: nextSection,
            normalized_key:
              nextSection !== entry.section ? nextNormalizedKey : undefined,
            revision: nextRevision,
            last_reviewed_at: timestamp,
            updated_at: timestamp,
          }),
        )
        .eq("user_id", userId)
        .eq("id", entry.id),
    );
    await recordMemoryEvent(
      userId,
      {
        entryId: entry.id,
        eventType: "updated",
        before: memoryEntryEventPayload(entry),
        after: memoryEntryEventPayload({
          ...entry,
          section: nextSection,
          topicTitle: nextTopicTitle,
          topicKey: normalizedTopicKey(nextTopicTitle),
          normalizedKey: nextNormalizedKey,
          revision: nextRevision,
          lastReviewedAt: timestamp,
          updatedAt: timestamp,
        }),
        reason: "System normalized a legacy topic title.",
        source: "legacy_cleanup",
      },
      db,
    );
  }
}

export async function listCanonicalMemoryEntries(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const rows: CanonicalMemoryEntryRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await checkedArray<CanonicalMemoryEntryRow>(db.from("canonical_memory_entries").select("*").eq("user_id", userId).order("updated_at", { ascending: false }).order("id").range(offset,offset+499));
    rows.push(...page);
    if (page.length < 500) break;
  }
  return rows.map(memoryEntryFromRow);
}

function classifyMemorySection(bodyMd: string): CanonicalMemorySection {
  const lower = bodyMd.toLowerCase();
  if (
    /\b(prefers|preference|boundary|boundaries|avoid|do not|don't|never|always|likes|wants|workflow|communication|communicate|reply style|writing style|voice|tone|concise|direct|polite|warm|formal|cadence|schedule|scheduled|daily|weekly|monthly|remind|reminder|routine)\b/.test(
      lower,
    )
  ) {
    return "preferences";
  }
  if (
    /\b(user is|user works|user lives|user studies|user speaks|user uses|user is based|user is located|creator|business|audience|timezone|location|profile|goal|revenue|offer)\b/.test(
      lower,
    )
  ) {
    return "user_profile";
  }
  return "durable_memory";
}

function normalizeBody(value: string) {
  return value
    .trim()
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, maxCanonicalMemoryLength);
}

const legacyTopicTitleLabels: ReadonlyArray<{ slug: string; label: string }> =
  [
    { slug: "manageridentity", label: "Manager identity" },
    { slug: "communicationstyle", label: "Communication style" },
    { slug: "operatingrules", label: "Operating rules" },
    { slug: "userprofile", label: "User profile" },
    { slug: "preferences", label: "Preferences" },
    { slug: "tools", label: "Tools & connections" },
    { slug: "durablememory", label: "Durable memory" },
    { slug: "routines", label: "Routines" },
  ];

function topicTitleSlug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function humanizeMemoryTopicTitle(title: string) {
  const trimmed = title.trim();
  if (!trimmed) return trimmed;
  const known = legacyTopicTitleLabels.find(
    (item) => item.slug === topicTitleSlug(trimmed),
  );
  if (known) return known.label;
  if (/^[a-z]+$/.test(trimmed)) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }
  return trimmed;
}

function normalizeTopicTitle(value: string) {
  return value
    .replace(/^#+\s*/, "")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function normalizedTopicKey(title: string) {
  return title
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function deriveTopicTitle(bodyMd: string, section: CanonicalMemorySection) {
  const heading = bodyMd.match(/^#{1,3}\s+(.+)$/m)?.[1];
  if (
    heading &&
    !/^(agents|user|memory|heartbeat|identity|soul|tools)\.md$/i.test(
      heading.trim(),
    )
  ) {
    return normalizeTopicTitle(heading);
  }
  if (section === "preferences") return "Preferences";
  if (section === "user_profile") return "About you";
  return "Saved context";
}

function isLegacyRawEntry(entry: CanonicalMemoryEntry) {
  return (
    !entry.topicKey &&
    (/^legacy canonical note\b/i.test(entry.sourceLabel) ||
      /^#\s*(?:AGENTS|USER|MEMORY|HEARTBEAT|IDENTITY|SOUL|TOOLS)\.md\b/im.test(
        entry.bodyMd,
      ))
  );
}

function normalizedMemoryKey(section: CanonicalMemorySection, bodyMd: string) {
  const normalized = bodyMd
    .toLowerCase()
    .replace(/[`*_>#()[\]{}]/g, " ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 18)
    .join(" ");
  return `${section}:${stableHash(normalized)}`;
}

function looksLikeRawPrivatePayload(value: string) {
  return /^(from|to|cc|bcc|subject):/im.test(value) && value.length > 500;
}

function memoryEntryFromRow(
  row: CanonicalMemoryEntryRow,
): CanonicalMemoryEntry {
  const section = normalizeCanonicalMemorySection(row.section);
  return {
    id: row.id,
    section,
    topicTitle: row.topic_title ?? deriveTopicTitle(row.body_md, section),
    topicKey: row.topic_key ?? undefined,
    revision: row.revision ?? 1,
    targetEntryId: row.target_entry_id ?? undefined,
    reconciliation: row.reconciliation ? { ...row.reconciliation,
      targets: row.reconciliation.targets ?? [], sources: row.reconciliation.sources ?? [],
      supersededIds: row.reconciliation.supersededIds ?? [], reason: row.reconciliation.reason ?? "" } : undefined,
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
    updatedAt: row.updated_at,
  };
}

function memoryEventFromRow(
  row: CanonicalMemoryEventRow,
): CanonicalMemoryEvent {
  return {
    id: row.id,
    entryId: row.entry_id ?? undefined,
    eventType: row.event_type,
    before: row.before_json ?? undefined,
    after: row.after_json ?? undefined,
    reason: row.reason ?? "",
    source: row.source ?? "",
    createdAt: row.created_at,
  };
}

function memoryEntryEventPayload(
  entry: CanonicalMemoryEntry,
): Record<string, unknown> {
  return {
    section: entry.section,
    topicTitle: entry.topicTitle,
    topicKey: entry.topicKey,
    revision: entry.revision,
    status: entry.status,
    bodyMd: entry.bodyMd,
    normalizedKey: entry.normalizedKey,
  };
}

async function getCanonicalMemoryEntry(
  userId: string,
  entryId: string,
  db: SupabaseLike,
) {
  return memoryEntryFromRow(
    await checkedSingle<CanonicalMemoryEntryRow>(
      db
        .from("canonical_memory_entries")
        .select("*")
        .eq("user_id", userId)
        .eq("id", entryId)
        .single(),
    ),
  );
}

async function listCanonicalMemoryEvents(userId: string, db: SupabaseLike) {
  const rows = await checkedArray<CanonicalMemoryEventRow>(
    db
      .from("canonical_memory_entry_events")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(40),
  );
  return rows.map(memoryEventFromRow);
}

async function listWorkingMemoryNotes(userId: string, db: SupabaseLike) {
  return checkedArray<WorkingMemoryNoteRow>(
    db
      .from("notes")
      .select(
        "id,folder_path,title,note_type,body_md,trust_state,tags,updated_at",
      )
      .eq("user_id", userId)
      .eq("note_type", "memory")
      .in("trust_state", ["working", "candidate"])
      .order("updated_at", { ascending: false })
      .limit(30),
  );
}

async function recordMemoryEvent(
  userId: string,
  input: {
    entryId?: string;
    eventType: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    reason: string;
    source: string;
  },
  db: SupabaseLike,
) {
  await checked(
    db.from("canonical_memory_entry_events").insert({
      id: randomUUID(),
      user_id: userId,
      entry_id: input.entryId ?? null,
      event_type: input.eventType,
      before_json: input.before ?? null,
      after_json: input.after ?? null,
      reason: input.reason,
      source: input.source,
    }),
  );
}

function compactRow<T extends Record<string, unknown>>(row: T) {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function stableHash(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

type SupabaseQueryResult<T> = {
  data: T | null;
  error: { message?: string } | null;
};

async function checked<T>(query: PromiseLike<SupabaseQueryResult<T>>) {
  const { data, error } = await withTransientSupabaseRetry(() => query);
  if (error) throw new Error(error.message);
  return data;
}

async function checkedArray<T>(
  query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  return (await checked(query)) ?? [];
}

async function checkedSingle<T>(
  query: PromiseLike<{ data: T | null; error: { message: string } | null }>,
) {
  const data = await checked(query);
  if (!data) throw new Error("Expected one row.");
  return data;
}

async function withTransientSupabaseRetry<
  T extends { error?: { message?: string } | null },
>(run: () => PromiseLike<T>, attempts = 3): Promise<T> {
  let lastResult: T | undefined;
  let lastThrown: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await run();
      lastResult = result;
      if (!isTransientSupabaseError(result.error?.message)) {
        return result;
      }
      lastThrown = new Error(
        result.error?.message ?? "Supabase request failed.",
      );
    } catch (error) {
      lastThrown = error;
      if (
        !isTransientSupabaseError(
          error instanceof Error ? error.message : String(error),
        )
      ) {
        throw error;
      }
    }

    if (attempt < attempts) {
      await new Promise((resolveDelay) =>
        setTimeout(resolveDelay, attempt * 500),
      );
    }
  }

  if (lastResult) return lastResult;
  throw lastThrown instanceof Error
    ? lastThrown
    : new Error("Supabase request failed.");
}

function isTransientSupabaseError(message: string | undefined) {
  return Boolean(
    message &&
    /fetch failed|connect timeout|und_err_connect_timeout|network/i.test(
      message,
    ),
  );
}

function memorySectionLabel(section: CanonicalMemorySection) {
  return sectionLabels.get(section) ?? section.replaceAll("_", " ");
}
