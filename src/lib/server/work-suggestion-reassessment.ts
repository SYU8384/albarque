import { createSupabaseAdmin } from "./supabase-admin";
import { processEmailWorkExtractionJobs } from "./email-work-store";
import { enqueueEmailWorkJob } from "./email-work-job-queue";
import { getSuggestionAssessments, loadSuggestionContext, suggestionQuery } from "./work-suggestion-store";
/** Bounded rolling scan: repeat page loads neither rerun the LLM nor starve later sources. */
export async function queueSuggestionReassessments(userId: string) {
  const db = createSupabaseAdmin();
  const state = await suggestionQuery<{ reassessment_cursor: string | null }>(db.from("work_suggestion_settings").select("reassessment_cursor").eq("user_id", userId).maybeSingle());
  let query = db.from("pending_workspace_mutations").select("id,proposal_batch_id,payload").eq("user_id", userId).eq("kind", "create_task").order("id").limit(20);
  if (state?.reassessment_cursor) query = query.gt("id", state.reassessment_cursor);
  const pending = await suggestionQuery<Array<{ id: string; proposal_batch_id: string; payload: { task?: { sourceEmailMessageId?: string } } }>>(query) ?? [];
  // Do not overwrite a concurrently edited global preference.
  await suggestionQuery(db.from("work_suggestion_settings").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true }));
  await suggestionQuery(db.from("work_suggestion_settings").update({ reassessment_cursor: pending.length === 20 ? pending.at(-1)!.id : null }).eq("user_id", userId));
  const assessments = await getSuggestionAssessments(userId, db, pending.map(p => p.proposal_batch_id));
  const bySource = new Map<string, typeof pending>();
  for (const item of pending) {
    const id = item.payload.task?.sourceEmailMessageId;
    if (id) bySource.set(id, [...(bySource.get(id) ?? []), item]);
  }
  let enqueued = 0;
  for (const [id, mutations] of bySource) {
    const context = await loadSuggestionContext(userId, id, db);
    if (mutations.every(m => assessments.some(a => a.mutation_id === m.id && a.context_fingerprint === context.fingerprint && a.assessment.version === 1))) continue;
    const result = await enqueueEmailWorkJob({ userId, messageId: id, kind: "suggestion_reassessment", dedupeKey: context.fingerprint, extractionVersion: 4 }, db);
    if (result.enqueued) enqueued++;
  }
  // Drain existing trigger-enqueued/retry jobs even when this scan added none.
  const processed = await processEmailWorkExtractionJobs(1, db, { kind: "suggestion_reassessment", userId });
  return { enqueued, processed: processed.length };
}

/** Surface a safe setup state, never provider payloads or credential paths. */
export async function getSuggestionAnalysisIssue(userId: string) {
  const db = createSupabaseAdmin();
  const latest = await suggestionQuery<{ last_error: string | null }>(db.from("email_work_extraction_jobs")
    .select("last_error").eq("user_id", userId).eq("kind", "suggestion_reassessment")
    .gt("attempts", 0).order("updated_at", { ascending: false }).limit(1).maybeSingle());
  return /No API key found|Missing API key/i.test(latest?.last_error ?? "") ? "runtime_credentials" as const : null;
}
