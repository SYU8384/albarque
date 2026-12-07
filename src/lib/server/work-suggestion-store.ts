import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";
import { DEFAULT_SUGGESTION_PREFERENCES, SUGGESTION_EMAIL_TYPES, SUGGESTION_MODES, decideSuggestion, groundSuggestionAssessment, normalizeSuggestionSender, type SuggestionAssessment, type SuggestionCategory, type SuggestionMode, type SuggestionPreferences, type SuggestionRule } from "@/lib/work-suggestion-policy";
import { emailWorkSourceText } from "@/lib/email-work-prompt";
import type { ProposedWorkspaceMutation } from "@/lib/types";
type DB = Pick<SupabaseClient, "from">;
export async function suggestionQuery<T>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T | null> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}
// Bound PostgREST IN URLs; large backlogs must not exceed gateway URI limits.
export async function suggestionRowsInChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{data: T[] | null; error: {message: string} | null}>) {
  const result: T[] = [];
  for (let start=0; start<ids.length; start+=40) result.push(...(await suggestionQuery<T[]>(read(ids.slice(start,start+40))) ?? []));
  return result;
}
export type AssessmentRow = { proposal_id: string; mutation_id: string; source_message_id: string; assessment: SuggestionAssessment; context_fingerprint: string; assessed_at: string };
export async function getSuggestionPreferences(userId: string, db: DB = createSupabaseAdmin()): Promise<SuggestionPreferences> {
  const [settings, rules] = await Promise.all([
    suggestionQuery<{ global_mode: SuggestionMode }>(db.from("work_suggestion_settings").select("global_mode").eq("user_id", userId).maybeSingle()),
    suggestionQuery<SuggestionRule[]>(db.from("work_suggestion_rules").select("scope,value,mode").eq("user_id", userId)),
  ]);
  return { globalMode: settings?.global_mode ?? DEFAULT_SUGGESTION_PREFERENCES.globalMode, rules: rules ?? [] };
}
export type SuggestionPreferenceCommand = { scope: "global" | SuggestionRule["scope"]; value?: string; mode: SuggestionMode | null };
export async function saveSuggestionPreference(userId: string, input: SuggestionPreferenceCommand, db: DB = createSupabaseAdmin()) {
  if (!["global", "category", "sender", "email_type"].includes(input.scope) || (input.mode !== null && !SUGGESTION_MODES.includes(input.mode))) throw new Error("Invalid suggestion preference.");
  const previous = await getSuggestionPreferences(userId, db);
  if (input.scope === "global") {
    if (!input.mode) throw new Error("A default mode is required.");
    await suggestionQuery(db.from("work_suggestion_settings").upsert({ user_id: userId, global_mode: input.mode, updated_at: new Date().toISOString() }));
    return { undo: { scope: "global", mode: previous.globalMode } as SuggestionPreferenceCommand };
  }
  let value = input.value?.trim() ?? "";
  if (!value || value.length > 320) throw new Error("A valid rule value is required.");
  if (input.scope === "sender") {
    value = normalizeSuggestionSender(value);
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) throw new Error("Use an exact sender email address.");
  }
  if (input.scope === "email_type" && !SUGGESTION_EMAIL_TYPES.includes(value as typeof SUGGESTION_EMAIL_TYPES[number])) throw new Error("Unknown email type.");
  if (input.scope !== "category" && input.mode !== null && input.mode !== "off") throw new Error("Sender and type rules only suppress suggestions.");
  if (input.scope === "category") {
    const label = await suggestionQuery<{ id: string }>(db.from("email_labels").select("id").eq("user_id", userId).eq("id", value).eq("kind", "custom").eq("status", "active").maybeSingle());
    if (!label) throw new Error("Active category was not found.");
  }
  if (input.mode === null) {
    await suggestionQuery(db.from("work_suggestion_rules").delete().eq("user_id", userId).eq("scope", input.scope).eq("value", value));
  } else {
    await suggestionQuery(db.from("work_suggestion_rules").upsert({ user_id: userId, scope: input.scope, value, mode: input.mode, category_id: input.scope === "category" ? value : null }, { onConflict: "user_id,scope,value" }));
  }
  return { undo: { scope: input.scope, value, mode: previous.rules.find(r => r.scope === input.scope && r.value === value)?.mode ?? null } as SuggestionPreferenceCommand };
}
async function listSuggestionCategories(userId: string, db: DB = createSupabaseAdmin()): Promise<SuggestionCategory[]> {
  const rows = await suggestionQuery<Array<{ id: string; name: string; description: string; counterexamples: string; updated_at: string }>>(db.from("email_labels").select("id,name,description,counterexamples,updated_at").eq("user_id", userId).eq("kind", "custom").eq("status", "active").order("name"));
  return (rows ?? []).map(r => ({ id: r.id, name: r.name, description: r.description, counterexamples: r.counterexamples, updatedAt: r.updated_at }));
}
export async function suggestionCategoriesByMessage(userId: string, ids: string[], db: DB, knownCategories?: SuggestionCategory[]) {
  const result = new Map<string, SuggestionCategory[]>();
  if (!ids.length) return result;
  const categories = knownCategories ?? await listSuggestionCategories(userId, db);
  const assignments = await suggestionRowsInChunks<{ message_id: string; label_id: string }>(ids, chunk => db.from("email_message_labels").select("message_id,label_id").eq("user_id", userId).eq("assignment_state", "applied").in("message_id", chunk));
  for (const assignment of assignments ?? []) {
    const c = categories.find(c => c.id === assignment.label_id);
    if (c) result.set(assignment.message_id, [...(result.get(assignment.message_id) ?? []), c]);
  }
  return result;
}
export type SuggestionSource = { account_id?: string | null; provider?: string; id: string; sender: string; subject: string; received_at: string; text_body?: string; gmail_thread_id?: string; in_reply_to?: string; message_id?: string; recipients?: string[]; cc?: string[] };
export async function loadSuggestionContext(userId: string, messageId: string, db: DB) {
  const source = await suggestionQuery<SuggestionSource>(db.from("email_messages").select("id,account_id,provider,sender,subject,received_at,text_body,gmail_thread_id,in_reply_to,message_id,recipients,cc").eq("user_id", userId).eq("id", messageId).single());
  if (!source) throw new Error("Suggestion source not found.");
  let thread: SuggestionSource[] = [];
  const select = "id,account_id,provider,sender,subject,received_at,text_body,recipients,cc";
  const mailboxQuery = () => {
    let query = db.from("email_messages").select(select).eq("user_id", userId);
    if (source.account_id) query = query.eq("account_id", source.account_id);
    if (source.provider) query = query.eq("provider", source.provider);
    return query;
  };
  if (source.account_id && source.gmail_thread_id) {
    thread = await suggestionQuery<SuggestionSource[]>(mailboxQuery().eq("gmail_thread_id", source.gmail_thread_id).order("received_at", { ascending: false }).limit(10)) ?? [];
  } else if (source.account_id && source.in_reply_to) {
    thread = await suggestionQuery<SuggestionSource[]>(mailboxQuery().eq("message_id", source.in_reply_to).limit(1)) ?? [];
  }
  // Provider thread identifiers are meaningful only inside their mailbox.
  thread = thread.filter(t => t.account_id === source.account_id && t.provider === source.provider);
  const fullSources = [source, ...thread.filter(t => t.id !== source.id)];
  const sources = fullSources.map(s => ({ ...s, text_body: s.text_body?.slice(0, 12000) ?? "", contentTruncated: (s.text_body?.length ?? 0) > 12000 }));
  const identities = await suggestionQuery<Array<{ from_email: string }>>(db.from("email_connectors").select("from_email").eq("user_id", userId).eq("status", "configured")) ?? [];
  const identity = identities.map(i => i.from_email).filter(Boolean).sort();
  const records = await suggestionQuery<Array<Record<string, unknown>>>(db.from("workspace_tasks").select("*").eq("user_id", userId).eq("source_email_message_id", messageId)) ?? [];
  const linkedRecords = records.map(r => Object.fromEntries(["id", "title", "description", "status", "due_at", "primary_link_type", "primary_link_id"].map(key => [key, r[key] ?? null]))).sort((a,b) => String(a.id).localeCompare(String(b.id)));
  const categoryMap = await suggestionCategoriesByMessage(userId, sources.map(s => s.id), db);
  const categories = categoryMap.get(messageId) ?? [];
  const categoriesBySource = Object.fromEntries([...categoryMap].sort(([a],[b]) => a.localeCompare(b)).map(([id,items]) => [id, [...items].sort((a,b) => a.id.localeCompare(b.id))]));
  const fingerprintCategories = Object.fromEntries(Object.entries(categoriesBySource).map(([id,items]) => [id, items.map(({ updatedAt: _updatedAt, ...category }) => category)]));
  const fingerprintSources = [...fullSources].sort((a,b) => a.id.localeCompare(b.id));
  // Version 4 requires reanalysis under mailbox-scoped evidence rules.
  const fingerprint = createHash("sha256").update(JSON.stringify({ suggestionPromptVersion: 4, sources: fingerprintSources, categories: fingerprintCategories, identity, linkedRecords })).digest("hex");
  return { sources, categories, categoriesBySource: fingerprintCategories, fingerprint, identity, linkedRecords };
}
export async function getSuggestionAssessments(userId: string, db: DB, proposalIds?: string[]) {
  const query = () => db.from("work_suggestion_assessments").select("*").eq("user_id", userId);
  if (proposalIds) return suggestionRowsInChunks<AssessmentRow>(proposalIds, chunk => query().in("proposal_id", chunk));
  return await suggestionQuery<AssessmentRow[]>(query()) ?? [];
}

export async function persistSuggestionAssessment(userId: string, proposalId: string, mutationId: string, sourceId: string, assessment: SuggestionAssessment, fingerprint: string, db: DB) {
  const assessedAt = new Date().toISOString();
  await suggestionQuery(db.from("work_suggestion_assessments").upsert({ user_id: userId, proposal_id: proposalId, mutation_id: mutationId, source_message_id: sourceId, assessment, context_fingerprint: fingerprint, assessed_at: assessedAt }, { onConflict: "user_id,proposal_id,mutation_id" }));
  await suggestionQuery(db.from("workspace_proposal_batches").update({ updated_at: assessedAt }).eq("user_id", userId).eq("id", proposalId).in("status", ["pending", "partially_approved"]));
}
/** Validate the current context and every stored quote before showing or applying advice. */
export async function validateSuggestionEvidence(userId: string, row: AssessmentRow, db: DB, context?: Awaited<ReturnType<typeof loadSuggestionContext>>) {
  const current = context ?? await loadSuggestionContext(userId, row.source_message_id, db);
  if (row.context_fingerprint !== current.fingerprint) return false;
  const grounded = groundSuggestionAssessment(row.assessment, current.sources.map(s => ({ id: s.id, text: emailWorkSourceText(s) })));
  if (grounded.deadlineDate !== row.assessment.deadlineDate || grounded.deadlineAt !== row.assessment.deadlineAt) return false;
  return (["ownershipEvidence", "relevanceEvidence", "deadlineEvidence"] as const).every(field =>
    (grounded[field]?.length ?? 0) === (row.assessment[field]?.length ?? 0));
}

/** Shared approval boundary, including review-packet dependencies and generic mutation APIs. */
export async function prepareWorkSuggestionsForApproval(userId: string, mutations: ProposedWorkspaceMutation[], db: DB) {
  const tasks = mutations.filter(m => m.kind === "create_task" && m.task.sourceEmailMessageId);
  if (!tasks.length) return;
  const preferences = await getSuggestionPreferences(userId, db);
  const ids = tasks.map(task => task.id);
  const rows = await suggestionQuery<AssessmentRow[]>(db.from("work_suggestion_assessments").select("*").eq("user_id", userId).in("mutation_id", ids)) ?? [];
  const rejected = await suggestionQuery<Array<{ mutation_id: string }>>(db.from("workspace_task_suggestion_decisions").select("mutation_id").eq("user_id", userId).in("mutation_id", ids));
  for (const task of tasks) {
    const row = rows.find(r => r.mutation_id === task.id);
    if (!row || rejected?.some(r => r.mutation_id === task.id)) throw new Error("This email suggestion is dismissed or awaiting analysis.");
    const evidenceIds = [...new Set([row.source_message_id, ...row.assessment.ownershipEvidence.map(e => e.messageId), ...row.assessment.relevanceEvidence.map(e => e.messageId)])];
    const [sources, categoryMap] = await Promise.all([
      suggestionQuery<Array<{ id: string; sender: string }>>(db.from("email_messages").select("id,sender").eq("user_id", userId).in("id", evidenceIds)),
      suggestionCategoriesByMessage(userId, evidenceIds, db),
    ]);
    if ((sources ?? []).length !== evidenceIds.length) throw new Error("Source evidence changed. Refresh before accepting.");
    const senders = (sources ?? []).map(source => source.sender);
    const categories = [...new Map([...categoryMap.values()].flatMap(items => items.map(c => [c.id,c] as const))).values()];
    const decision = decideSuggestion(row.assessment, preferences, categories, senders);
    if (!decision.destination) throw new Error(decision.reason);
    if (task.kind === "create_task" && (task.task.sourceEmailMessageId !== row.source_message_id || !await validateSuggestionEvidence(userId, row, db))) throw new Error("Source evidence changed. Refresh before accepting.");
    if (task.kind === "create_task") {
      const edited = new Set(task.userEditedFields ?? []);
      if (row.assessment.title && !edited.has("title")) task.task.title = row.assessment.title;
      if (!["dueAt", "deadlineAt", "deadlineDate"].some(field => edited.has(field))) {
        task.task.dueAt = row.assessment.deadlineAt;
        task.task.deadlineAt = row.assessment.deadlineAt;
        task.task.deadlineDate = row.assessment.deadlineDate ?? row.assessment.deadlineAt?.slice(0, 10);
      }
      task.task.owner = "user";
    }
  }
}

export type SuggestionVisibilityCommand = { scope: "visibility"; categoryId: string; visible: boolean };
export async function getSuggestionView(userId: string, db: DB = createSupabaseAdmin()) {
  const [rows, settings] = await Promise.all([
    suggestionQuery<Array<{id: string; name: string; description: string; counterexamples: string; updated_at: string; show_in_default_work: boolean}>>(db.from("email_labels").select("id,name,description,counterexamples,updated_at,show_in_default_work").eq("user_id", userId).eq("kind", "custom").eq("status", "active").order("name")),
    suggestionQuery<{show_uncategorized: boolean}>(db.from("work_suggestion_settings").select("show_uncategorized").eq("user_id", userId).maybeSingle()),
  ]);
  return {
    categories: (rows ?? []).map(r => ({id:r.id, name:r.name, description:r.description, counterexamples:r.counterexamples, updatedAt:r.updated_at})),
    visibility: { categories: Object.fromEntries((rows ?? []).map(c => [c.id, c.show_in_default_work ?? true])), showUncategorized: settings?.show_uncategorized ?? true },
  };
}

export async function saveSuggestionVisibility(userId: string, input: SuggestionVisibilityCommand, db: DB = createSupabaseAdmin()) {
  if (typeof input.visible !== "boolean" || typeof input.categoryId !== "string") throw new Error("Invalid visibility preference.");
  if (input.categoryId === "uncategorized") {
    await suggestionQuery(db.from("work_suggestion_settings").upsert({user_id: userId, show_uncategorized: input.visible, updated_at: new Date().toISOString()}));
  } else {
    const row = await suggestionQuery<{id: string}>(db.from("email_labels").update({show_in_default_work: input.visible}).eq("user_id", userId).eq("id", input.categoryId).eq("kind", "custom").eq("status", "active").select("id").maybeSingle());
    if (!row) throw new Error("Active category was not found.");
  }
  return { visibilitySaved: true };
}
