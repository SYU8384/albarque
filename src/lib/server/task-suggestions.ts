import { decideSuggestion, type SuggestionAssessment, type SuggestionCategory, type SuggestionDestination } from "@/lib/work-suggestion-policy";
import { loadSuggestionContext, validateSuggestionEvidence, suggestionRowsInChunks, getSuggestionView, getSuggestionPreferences, getSuggestionAssessments, suggestionCategoriesByMessage, type SuggestionSource } from "./work-suggestion-store";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";
import {
  getReviewPacket,
  listTaskSuggestionCandidates,
  getReviewPacketsByIds,
  updateReviewPacket,
  type ReviewPacket,
} from "./review-store";

type SupabaseLike = Pick<SupabaseClient, "from">;

type RejectedSuggestionRow = {
  proposal_batch_id: string;
  mutation_id: string;
  title: string;
  decided_at: string;
};

export type TaskSuggestion = {
  proposalId: string;
  mutationId: string;
  title: string;
  summary: string;
  deadlineAt?: string;
  source: {
    id: string;
    sender: string;
    subject: string;
    receivedAt: string;
  };
  packet: ReviewPacket;
  destination: SuggestionDestination;
  categories: SuggestionCategory[];
  assessment: SuggestionAssessment;
  assessedAt: string;
  evidenceSources?: Array<{ id: string; sender: string; subject: string; receivedAt: string }>;
  contextLimited?: boolean;
};

async function checked<T>(
  query: PromiseLike<{ data: T | null; error: { message: string } | null }>,
) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

export const TASK_SUGGESTION_LIMIT = 20;

export async function listTaskSuggestionPage(
  userId: string,
  options: { destination?: SuggestionDestination | "all"; category?: string; page?: number } = {},
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const [packets, rejected, preferences, view] = await Promise.all([
    listTaskSuggestionCandidates(userId, db),
    checked<RejectedSuggestionRow[]>(db.from("workspace_task_suggestion_decisions").select("proposal_batch_id,mutation_id,title,decided_at").eq("user_id", userId).eq("status", "rejected")),
    getSuggestionPreferences(userId, db),
    getSuggestionView(userId, db),
  ]);
  const rows = await getSuggestionAssessments(userId, db, packets.map(p => p.id));
  const sourceIds = [...new Set(rows.flatMap(r => [r.source_message_id, ...r.assessment.ownershipEvidence.map(e => e.messageId), ...r.assessment.relevanceEvidence.map(e => e.messageId)]))];
  const [sourceRows, categoriesByMessage] = await Promise.all([
    sourceIds.length ? suggestionRowsInChunks<SuggestionSource>(sourceIds, chunk => db.from("email_messages").select("id,sender,subject,received_at").eq("user_id", userId).in("id", chunk)) : [],
    suggestionCategoriesByMessage(userId, sourceIds, db, view.categories),
  ]);
  const sources = new Map((sourceRows ?? []).map(s => [s.id, s]));
  const rejectedIds = new Set((rejected ?? []).map(r => r.proposal_batch_id + ":" + r.mutation_id));
  const assessments = new Map(rows.map(r => [r.proposal_id + ":" + r.mutation_id, r]));
  const all: Omit<TaskSuggestion, "packet">[] = [];
  let pendingAnalysis = 0;
  const contexts = new Map<string, Promise<Awaited<ReturnType<typeof loadSuggestionContext>>>>();
  const suppressed: Record<string, number> = {};
  for (const packet of packets) {
    for (const mutation of packet.mutations) {
      if (mutation.kind !== "create_task" || mutation.selected === false || rejectedIds.has(packet.id + ":" + mutation.id)) continue;
      const row = assessments.get(packet.id + ":" + mutation.id);
      if (!row) { pendingAnalysis++; continue; }
      const source = sources.get(row.source_message_id);
      if (!source || mutation.task.sourceEmailMessageId !== source.id) continue;
      const evidenceIds = [...new Set([source.id, ...row.assessment.ownershipEvidence.map(e => e.messageId), ...row.assessment.relevanceEvidence.map(e => e.messageId)])];
      if (evidenceIds.some(id => !sources.has(id))) { pendingAnalysis++; continue; }
      const categories = [...new Map(evidenceIds.flatMap(id => (categoriesByMessage.get(id) ?? []).map(c => [c.id,c] as const))).values()];
      const decision = decideSuggestion(row.assessment, preferences, categories, evidenceIds.flatMap(id => sources.has(id) ? [sources.get(id)!.sender] : []));
      if (!decision.destination) { suppressed[decision.reason] = (suppressed[decision.reason] ?? 0) + 1; continue; }
      if (!contexts.has(source.id)) contexts.set(source.id, loadSuggestionContext(userId, source.id, db));
      const context = await contexts.get(source.id)!;
      if (!await validateSuggestionEvidence(userId, row, db, context)) { pendingAnalysis++; continue; }
      all.push({
        evidenceSources: context.sources.map(s => ({ id: s.id, sender: s.sender, subject: s.subject, receivedAt: s.received_at })),
        contextLimited: context.sources.some(s => s.contentTruncated) || context.sources.length >= 10,
        proposalId: packet.id, mutationId: mutation.id,
        title: mutation.userEditedFields?.includes("title") ? mutation.task.title ?? packet.title : row.assessment.title ?? mutation.task.title ?? packet.title, summary: row.assessment.explanation ?? row.assessment.relevance,
        deadlineAt: row.assessment.deadlineAt ?? row.assessment.deadlineDate,
        source: { id: source.id, sender: source.sender, subject: source.subject, receivedAt: source.received_at },
        destination: decision.destination, categories, assessment: row.assessment, assessedAt: row.assessed_at,
      });
    }
  }
  all.sort((a,b) => {
    const urgency = (s: Omit<TaskSuggestion, "packet">) => s.deadlineAt ? Date.parse(s.deadlineAt) : Infinity;
    return urgency(a) - urgency(b) || (a.destination === "for_you" ? 0 : 1) - (b.destination === "for_you" ? 0 : 1) || b.assessment.confidence - a.assessment.confidence || Date.parse(b.source.receivedAt) - Date.parse(a.source.receivedAt) || a.mutationId.localeCompare(b.mutationId);
  });
  const categoryMatches = (s: Omit<TaskSuggestion, "packet">) => (options.category === "default" ? (s.categories.length ? s.categories.every(c => view.visibility.categories[c.id] !== false) : view.visibility.showUncategorized) : (!options.category || options.category === "all" || (options.category === "uncategorized" ? !s.categories.length : s.categories.some(c => c.id === options.category))));
  const filtered = all.filter(categoryMatches);
  const counts = { for_you: filtered.filter(s => s.destination === "for_you").length, consider: filtered.filter(s => s.destination === "consider").length };
  const destination = options.destination ?? "for_you";
  const lane = destination === "all" ? filtered : filtered.filter(s => s.destination === destination);
  const page = Math.min(Math.max(Math.floor(options.page ?? 1), 1), Math.max(1, Math.ceil(lane.length / TASK_SUGGESTION_LIMIT)));
  const pageItems = lane.slice((page-1)*TASK_SUGGESTION_LIMIT, page*TASK_SUGGESTION_LIMIT);
  const hydrated = new Map((await getReviewPacketsByIds(userId, [...new Set(pageItems.map(s => s.proposalId))], db)).map(packet => [packet.id, packet]));
  return {
    suggestions: pageItems.flatMap(s => {
      const packet = hydrated.get(s.proposalId);
      return packet?.mutations.some(m => m.id === s.mutationId && m.selected !== false) ? [{...s, packet}] : [];
    }),
    counts, page, hasMore: page*TASK_SUGGESTION_LIMIT < lane.length,
    categories: view.categories,
    hasUncategorized: all.some(s => !s.categories.length),
    rejected: (rejected ?? []).sort((a,b) => b.decided_at.localeCompare(a.decided_at)).map(row => ({ id: `${row.proposal_batch_id}:${row.mutation_id}`, title: row.title, decidedAt: row.decided_at })),
    pendingAnalysis, suppressed,
  };
}

export async function resolveTaskSuggestion(
  userId: string,
  input: { proposalId: string; mutationId: string; action: "accept" | "reject"; expectedUpdatedAt?: string; expectedAssessmentAt?: string },
  db: SupabaseLike = createSupabaseAdmin(),
) {
  const packet = await getReviewPacket(userId, input.proposalId, db);
  const mutation = packet.mutations.find((item) => item.id === input.mutationId);
  if (!mutation || mutation.kind !== "create_task") {
    throw new Error("Task suggestion was not found.");
  }

  if (input.action === "accept") {
    const rows = await getSuggestionAssessments(userId, db, [packet.id]);
    const assessment = rows.find(row => row.mutation_id === mutation.id);
    if (!input.expectedAssessmentAt || assessment?.assessed_at !== input.expectedAssessmentAt) throw new Error("Suggestion analysis changed. Refresh before accepting.");
    return updateReviewPacket(
      userId,
      packet.id,
      {
        action: "approve_selected",
        selectedMutationIds: [mutation.id],
        expectedUpdatedAt: input.expectedUpdatedAt ?? packet.updatedAt,
      },
      db,
      { taskOnly: true },
    );
  }

  const selectedMutationIds = packet.selectedMutationIds.filter(
    (id) => id !== mutation.id,
  );
  const result = await updateReviewPacket(
    userId,
    packet.id,
    {
      action: "update_selection",
      selectedMutationIds,
      expectedUpdatedAt: input.expectedUpdatedAt ?? packet.updatedAt,
    },
    db,
  );
  const now = new Date().toISOString();
  const { error } = await db
    .from("workspace_task_suggestion_decisions")
    .upsert(
      {
        user_id: userId,
        proposal_batch_id: packet.id,
        mutation_id: mutation.id,
        status: "rejected",
        title: mutation.task.title ?? packet.title,
        decided_at: now,
        updated_at: now,
      },
      { onConflict: "user_id,proposal_batch_id,mutation_id" },
    );
  if (error) throw new Error(error.message);
  return result;
}
