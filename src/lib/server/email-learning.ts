import type { SupabaseClient } from "@supabase/supabase-js";
import { accountSendReceipt } from "@/lib/email-accounts";
import { detectEmailLanguage, normalizeEmailLanguage } from "@/lib/email-language";
import { resolveAgentInvocation } from "./agent-invocation";
import { applyCanonicalMemoryWrites } from "./canonical-memory";
import { normalizeAgentMemoryWrites } from "./memory-writes";
import { createSupabaseAdmin } from "./supabase-admin";
import { getWorkspaceForUser } from "./workspace-store";
import { cancelGmailSentLearningBackfill } from "./gmail-inbound";
import { processJobQueue, type JobQueueAdapter } from "./job-queue";
import { modelReadiness } from "./ai-capabilities";

const ACTIVITY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_GUIDANCE_LENGTH = 600;
const MAX_ACTIVITY_LENGTH = 360;

type SupabaseLike = Pick<SupabaseClient, "from" | "rpc">;

type LearningActivity = {
  summary?: unknown;
  confidence?: unknown;
  sensitivity?: unknown;
  occurredAt?: unknown;
};

type LearningResult = {
  writingProfile?: { language?: unknown; guidance?: unknown };
  activities?: LearningActivity[];
};

export function normalizeSentEmailLearningResult(value: LearningResult | undefined, fallbackLanguage: string) {
  const language = normalizeEmailLanguage(String(value?.writingProfile?.language ?? fallbackLanguage)) || "en";
  const guidance = String(value?.writingProfile?.guidance ?? "")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, "")
    .replace(/\s+/gu, " ").replace(/\s+([,.;:!?])/gu, "$1")
    .trim()
    .slice(0, MAX_GUIDANCE_LENGTH);
  const activities = (value?.activities ?? []).flatMap((activity) => {
    if (activity.confidence !== "high" || activity.sensitivity !== "normal") return [];
    const summary = String(activity.summary ?? "").replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, "").replace(/\s+/gu, " ").replace(/\s+([,.;:!?])/gu, "$1").trim().slice(0, MAX_ACTIVITY_LENGTH);
    if (!summary) return [];
    const occurredAt = typeof activity.occurredAt === "string" && !Number.isNaN(Date.parse(activity.occurredAt))
      ? activity.occurredAt
      : undefined;
    return [{ summary, ...(occurredAt ? { occurredAt } : {}) }];
  });
  return {
    ...(guidance ? { writingProfile: { language, guidance } } : {}),
    activities
  };
}

type SentEmailProvenance = { accountId?: string; fingerprint: string; sentAt?: string; revisionWeight: number };

async function sentEmailProvenance(input: {
  userId: string;
  emailMessageId?: string | null;
  draftId?: string | null;
  revisionWeight?: number;
  sourceFingerprint?: string;
}, db: SupabaseLike): Promise<SentEmailProvenance> {
  if (input.emailMessageId) {
    const result = await db.from("email_messages").select("gmail_message_id,message_id,received_at,account_id,resend_email_id,direction").eq("user_id", input.userId).eq("id", input.emailMessageId).maybeSingle();
    if (result.error || !result.data) throw new Error(result.error?.message ?? "Sent email was not found.");
    const row = result.data as { account_id?: string; direction?: string; resend_email_id?: string; gmail_message_id?: string | null; message_id?: string | null; received_at?: string | null };
    if (row.direction !== "outgoing") throw new Error("Only confirmed sent mail can be learned from.");
    return {
      accountId: row.account_id,
      fingerprint: input.sourceFingerprint ?? (row.account_id && row.gmail_message_id ? `account-sent:${row.account_id}:${accountSendReceipt(row.account_id, row.gmail_message_id)}` : undefined) ?? (row.resend_email_id?.startsWith("account-sent:") ? row.resend_email_id : row.gmail_message_id ? `gmail:${row.gmail_message_id}` : `message:${row.message_id ?? input.emailMessageId}`),
      sentAt: row.received_at ?? undefined,
      revisionWeight: Math.max(1, Math.min(5, Math.floor(input.revisionWeight ?? 1)))
    };
  }
  if (input.draftId) {
    const draft = await db.from("email_drafts").select("sent_message_id,updated_at,provider,account_id,state").eq("user_id", input.userId).eq("id", input.draftId).maybeSingle();
    if (draft.error || !draft.data) throw new Error(draft.error?.message ?? "Sent draft was not found.");
    const row = draft.data as { account_id?: string; state?: string; sent_message_id?: string | null; updated_at?: string | null; provider?: string | null };
    if (!["sent", "delivered"].includes(row.state ?? "")) throw new Error("Only confirmed sent drafts can be learned from.");
    const revisions = await db.from("email_draft_revisions").select("id", { count: "exact", head: true }).eq("draft_id", input.draftId);
    if (revisions.error) throw new Error(revisions.error.message);
    return {
      accountId: row.account_id,
      fingerprint: row.account_id && row.sent_message_id ? `account-sent:${row.account_id}:${row.sent_message_id}` : row.sent_message_id ? `${row.provider === "gmail" ? "gmail" : "provider"}:${row.sent_message_id}` : `draft:${input.draftId}`,
      sentAt: row.updated_at ?? undefined,
      revisionWeight: Math.max(1, Math.min(5, Math.floor(input.revisionWeight ?? 1) + Math.min(4, revisions.count ?? 0)))
    };
  }
  throw new Error("A sent email or draft is required.");
}

export async function enqueueSentEmailLearning(input: {
  userId: string;
  sourceKind: "gmail_sent" | "albarque_sent" | "provider_sent";
  sourceFingerprint?: string;
  emailMessageId?: string | null;
  draftId?: string | null;
  revisionWeight?: number;
  db?: SupabaseLike;
}) {
  const db = input.db ?? createSupabaseAdmin();
  const settings = await db.from("email_learning_settings").select("enabled,policy_accepted_at,forget_before,learning_since").eq("user_id", input.userId).maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  const setting = settings.data as { enabled?: boolean; policy_accepted_at?: string | null; forget_before?: string | null; learning_since?: string | null } | null;
  if (!setting || !setting.enabled || !setting.policy_accepted_at) return { enqueued: false, disabled: true };
  const provenance = await sentEmailProvenance(input, db);
  if (!await learningAccountPolicy(input.userId, provenance.accountId, db, provenance.sentAt)) return { enqueued: false, disabled: true };
  if (setting.learning_since && provenance.sentAt && Date.parse(provenance.sentAt) < Date.parse(setting.learning_since)) return { enqueued: false, disabled: true };
  if (setting.forget_before && provenance.sentAt && Date.parse(provenance.sentAt) <= Date.parse(setting.forget_before)) {
    return { enqueued: false, forgotten: true };
  }
  const { data, error } = await db.from("email_learning_observations").insert({
    user_id: input.userId,
    source_kind: input.sourceKind,
    account_id: provenance.accountId ?? null,
    email_message_id: input.emailMessageId ?? null,
    draft_id: input.draftId ?? null,
    source_fingerprint: provenance.fingerprint,
    source_sent_at: provenance.sentAt ?? new Date().toISOString(),
    revision_weight: provenance.revisionWeight
  }).select("id").maybeSingle();
  if (error && /duplicate key/i.test(error.message)) return { enqueued: false, duplicate: true };
  if (error || !data) throw new Error(error?.message ?? "Could not record sent email learning.");
  const { error: jobError } = await db.from("email_learning_jobs").insert({ user_id: input.userId, observation_id: (data as { id: string }).id });
  if (jobError && !/duplicate key/i.test(jobError.message)) throw new Error(jobError.message);
  return { enqueued: true, observationId: (data as { id: string }).id };
}
export async function processSentEmailLearningJobs(limit = 5, db: SupabaseLike = createSupabaseAdmin()) {
  const adapter: JobQueueAdapter<{ id: string; user_id: string; observation_id: string }> = {
    name: "email-learning",
    batchSize: { min: 1, max: 20, default: 5 },
    concurrency: { default: 1, max: 1 },
    claim: async (claimLimit) => {
      const claim = await db.rpc("om_claim_email_learning_jobs", { p_limit: claimLimit });
      if (claim.error) throw new Error(claim.error.message);
      return (claim.data ?? []) as Array<{ id: string; user_id: string; observation_id: string }>;
    },
    process: (job) => processOneSentEmailLearningJob(job, db),
    complete: async (job) => {
      await db.from("email_learning_jobs").update({ status: "succeeded", completed_at: new Date().toISOString(), last_error: null }).eq("id", job.id);
    },
    fail: async (job, classified) => {
      await db.from("email_learning_jobs").update({ status: "failed", last_error: classified.message.slice(0, 1200), run_after: new Date(Date.now() + 5 * 60 * 1000).toISOString() }).eq("id", job.id);
    },
  };
  return processJobQueue(adapter, limit);
}

/**
 * The desktop background drain for sent-email learning. The hosted service ran
 * this from a cron route; the desktop app has no cron, so without this queue
 * sent mail was recorded for learning and never learned from. While AI is not
 * ready the jobs wait, rather than spending their three attempts on failures.
 */
export async function drainSentEmailLearning(db: SupabaseLike = createSupabaseAdmin(), readiness: () => Promise<string> = () => modelReadiness("learn_from_sent_email")) {
  if (await readiness() !== "ready") return { processed: 0 };
  const results = await processSentEmailLearningJobs(5, db);
  return { processed: results.length };
}

async function processOneSentEmailLearningJob(job: { user_id: string; observation_id: string }, db: SupabaseLike) {
  const learning = await db.from("email_learning_settings").select("enabled,policy_accepted_at,learning_revision,learning_since").eq("user_id", job.user_id).maybeSingle();
  if (learning.error) throw new Error(learning.error.message);
  const learningSettings = learning.data as { enabled?: boolean; policy_accepted_at?: string | null; learning_revision?: number; learning_since?: string | null } | null;
  if (!learningSettings?.enabled || !learningSettings.policy_accepted_at) return;
  const observationResult = await db.from("email_learning_observations")
    .select("id,account_id,created_at,source_kind,revision_weight,source_sent_at,email_message_id,draft_id,email_messages(subject,text_body,received_at),email_drafts(subject,suggested_reply,reply_language,updated_at)")
    .eq("user_id", job.user_id).eq("id", job.observation_id).maybeSingle();
  if (observationResult.error || !observationResult.data) throw new Error(observationResult.error?.message ?? "Sent email observation was not found.");
  const observation = observationResult.data as Record<string, unknown>;
  if (learningSettings.learning_since && [observation.created_at, observation.source_sent_at].some(time => Date.parse(String(time)) < Date.parse(learningSettings.learning_since!))) return;
  const sourcePolicy = await learningAccountPolicy(job.user_id, typeof observation.account_id === "string" ? observation.account_id : undefined, db, String(observation.source_sent_at ?? observation.created_at ?? ""));
  if (!sourcePolicy) return;
  const message = observation.email_messages as { subject?: string; text_body?: string; received_at?: string } | null;
  const draft = observation.email_drafts as { subject?: string; suggested_reply?: string; reply_language?: string; updated_at?: string } | null;
  const body = String(message?.text_body ?? draft?.suggested_reply ?? "").trim();
  if (!body) return;
  const language = normalizeEmailLanguage(draft?.reply_language) || detectEmailLanguage({ subject: String(message?.subject ?? draft?.subject ?? ""), text: body });
  const workspace = await getWorkspaceForUser(job.user_id, db);
  const invocation = await resolveAgentInvocation(job.user_id, { workspace });
  const response = await invocation.run({
    mode: "learn_from_sent_email",
    userMessage: "Learn bounded personal email style and safe recent activity from this user-authored sent email.",
    sentEmailLearningInput: {
      subject: String(message?.subject ?? draft?.subject ?? ""),
      body,
      language,
      revisionWeight: Number(observation.revision_weight ?? 1),
      occurredAt: String(observation.source_sent_at ?? message?.received_at ?? draft?.updated_at ?? new Date().toISOString())
    }
  }, { disableTools: true });
  const freshPolicy = await learningAccountPolicy(job.user_id, typeof observation.account_id === "string" ? observation.account_id : undefined, db, String(observation.source_sent_at ?? observation.created_at ?? ""));
  const freshSettings = await db.from("email_learning_settings").select("enabled,policy_accepted_at,learning_revision,learning_since").eq("user_id", job.user_id).maybeSingle();
  if (!freshPolicy || freshPolicy.revision !== sourcePolicy.revision || freshSettings.error || !freshSettings.data?.enabled || !freshSettings.data?.policy_accepted_at || (freshSettings.data.learning_revision ?? 0) !== (learningSettings.learning_revision ?? 0)) return;
  const normalized = normalizeSentEmailLearningResult(response.sentEmailLearning, language);
  if (normalized.writingProfile) {
    const sourceSentAt = String(observation.source_sent_at ?? new Date().toISOString());
    const reset = await db.from("email_writing_profile_resets").select("reset_at").eq("user_id", job.user_id).eq("language", normalized.writingProfile.language).maybeSingle();
    if (reset.error) throw new Error(reset.error.message);
    const resetAt = (reset.data as { reset_at?: string } | null)?.reset_at;
    if (!resetAt || Date.parse(sourceSentAt) > Date.parse(resetAt)) {
      const current = await db.from("email_writing_profiles").select("guidance,sample_count,manual_override").eq("user_id", job.user_id).eq("language", normalized.writingProfile.language).maybeSingle();
      if (current.error) throw new Error(current.error.message);
      const existing = current.data as { guidance?: string; sample_count?: number; manual_override?: boolean } | null;
      const { error } = await db.from("email_writing_profiles").upsert({
        user_id: job.user_id,
        language: normalized.writingProfile.language,
        guidance: existing?.manual_override ? existing.guidance : normalized.writingProfile.guidance,
        sample_count: Math.max(1, Number(existing?.sample_count ?? 0) + Number(observation.revision_weight ?? 1)),
        manual_override: Boolean(existing?.manual_override),
        updated_at: new Date().toISOString()
      }, { onConflict: "user_id,language" });
      if (error) throw new Error(error.message);
    }
  }  if (normalized.activities.length) {
    const now = new Date();
    const { error } = await db.from("email_activity_context").insert(normalized.activities.map((activity) => ({
      user_id: job.user_id,
      observation_id: job.observation_id,
      summary: activity.summary,
      occurred_at: activity.occurredAt ?? now.toISOString(),
      expires_at: new Date(now.getTime() + ACTIVITY_RETENTION_MS).toISOString()
    })));
    if (error) throw new Error(error.message);
  }
  if (response.memoryWrites?.length && workspace.memoryAutoMode !== "off") {
    await applyCanonicalMemoryWrites(job.user_id, normalizeAgentMemoryWrites(response.memoryWrites, new Date(), { sourceLabel: "Sent email learning", sourceType: "gmail" }), { mode: workspace.memoryAutoMode, db, emailMessageId: typeof observation.email_message_id === "string" ? observation.email_message_id : undefined });
  }
}





export async function getSentEmailLearningDashboard(userId: string, db: SupabaseLike = createSupabaseAdmin()) {
  const [settings, profiles, activities, observations, evidence] = await Promise.all([
    db.from("email_learning_settings").select("enabled,style_enabled,policy_accepted_at,backfill_started_at").eq("user_id", userId).maybeSingle(),
    db.from("email_writing_profiles").select("language,guidance,sample_count,updated_at,manual_override").eq("user_id", userId).order("language"),
    db.from("email_activity_context").select("id,summary,occurred_at,expires_at").eq("user_id", userId).gt("expires_at", new Date().toISOString()).order("occurred_at", { ascending: false }).limit(30),
    db.from("email_learning_observations").select("id", { count: "exact", head: true }).eq("user_id", userId),
    db.from("email_learning_observations").select("id,source_kind,email_message_id,draft_id,source_sent_at,created_at").eq("user_id", userId).order("source_sent_at", { ascending: false }).limit(30)
  ]);
  for (const result of [settings, profiles, activities, observations, evidence]) if (result.error) throw new Error(result.error.message);
  return {
    settings: settings.data ?? { enabled: true, style_enabled: true, policy_accepted_at: null, backfill_started_at: null },
    profiles: profiles.data ?? [],
    activities: activities.data ?? [],
    observationCount: observations.count ?? 0,
    evidence: evidence.data ?? []
  };
}
export async function updateSentEmailLearningSettings(userId: string, input: { enabled?: boolean; styleEnabled?: boolean; acceptPolicy?: boolean }, db: SupabaseLike = createSupabaseAdmin()) {
  const now = new Date().toISOString();
  const prior = await db.from("email_learning_settings").select("policy_accepted_at,forget_before").eq("user_id", userId).maybeSingle();
  if (prior.error) throw new Error(prior.error.message);
  const update = {
    user_id: userId,
    ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
    ...(typeof input.styleEnabled === "boolean" ? { style_enabled: input.styleEnabled } : {}),
    ...(input.acceptPolicy ? { policy_accepted_at: now } : {}),
    updated_at: now
  };
  const { error } = await db.from("email_learning_settings").upsert(update, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
  return getSentEmailLearningDashboard(userId, db);
}

export async function updateEmailWritingProfile(userId: string, language: string, guidance: string, db: SupabaseLike = createSupabaseAdmin()) {
  const normalizedLanguage = normalizeEmailLanguage(language);
  const normalizedGuidance = guidance.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, "").replace(/\s+/gu, " ").trim().slice(0, MAX_GUIDANCE_LENGTH);
  if (!normalizedLanguage || !normalizedGuidance) throw new Error("A language and compact writing guidance are required.");
  const { error } = await db.from("email_writing_profiles").upsert({
    user_id: userId,
    language: normalizedLanguage,
    guidance: normalizedGuidance,
    sample_count: 1,
    manual_override: true,
    updated_at: new Date().toISOString()
  }, { onConflict: "user_id,language" });
  if (error) throw new Error(error.message);
  return getSentEmailLearningDashboard(userId, db);
}
export async function forgetSentEmailLearning(userId: string, language: string | undefined, db: SupabaseLike = createSupabaseAdmin()) {
  const now = new Date().toISOString();
  if (language) {
    const normalizedLanguage = normalizeEmailLanguage(language);
    if (!normalizedLanguage) throw new Error("A valid language is required.");
    const { error } = await db.from("email_writing_profiles").delete().eq("user_id", userId).eq("language", normalizedLanguage);
    if (error) throw new Error(error.message);
    const { error: resetError } = await db.from("email_writing_profile_resets").upsert({ user_id: userId, language: normalizedLanguage, reset_at: now }, { onConflict: "user_id,language" });
    if (resetError) throw new Error(resetError.message);
  } else {
    for (const table of ["email_activity_context", "email_learning_jobs", "email_learning_observations", "email_writing_profiles", "email_writing_profile_resets"]) {
      const { error } = await db.from(table).delete().eq("user_id", userId);
      if (error) throw new Error(error.message);
    }
    await cancelGmailSentLearningBackfill(userId);
    const { error } = await db.from("email_learning_settings").update({ forget_before: now, backfill_started_at: null, updated_at: now }).eq("user_id", userId);
    if (error) throw new Error(error.message);
  }
  return getSentEmailLearningDashboard(userId, db);
}
export async function getEmailWritingProfileGuidance(userId: string, language: string, db: SupabaseLike = createSupabaseAdmin()) {
  const settings = await db.from("email_learning_settings").select("enabled,style_enabled,policy_accepted_at").eq("user_id", userId).maybeSingle();
  if (settings.error || !settings.data) return "";
  const current = settings.data as { enabled?: boolean; style_enabled?: boolean; policy_accepted_at?: string | null };
  if (!current.style_enabled || !current.policy_accepted_at) return "";
  const normalizedLanguage = normalizeEmailLanguage(language);
  if (!normalizedLanguage) return "";
  const profile = await db.from("email_writing_profiles").select("guidance").eq("user_id", userId).eq("language", normalizedLanguage).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  const guidance = String((profile.data as { guidance?: string } | null)?.guidance ?? "").trim();
  return guidance ? `Apply this user-approved ${normalizedLanguage} email writing profile when it fits the request: ${guidance}` : "";
}

async function learningAccountPolicy(userId: string, accountId: string | undefined, db: SupabaseLike, createdAt?: string): Promise<{ revision: string } | null> {
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL !== "true") return { revision: "legacy" };
  if (!accountId) return null;
  const { data, error } = await db.from("email_accounts").select("enabled,ai_enabled,learning_source_enabled,status,automation_since,automation_revision,learning_since,learning_revision").eq("user_id", userId).eq("id", accountId).maybeSingle();
  if (error) throw new Error("Could not verify the learning source.");
  if (!data || !data.enabled || !data.ai_enabled || !data.learning_source_enabled || data.status !== "connected") return null;
  if (createdAt && data.automation_since && Date.parse(createdAt) < Date.parse(data.automation_since)) return null;
  if (createdAt && data.learning_since && Date.parse(createdAt) < Date.parse(data.learning_since)) return null;
  return { revision: `${data.automation_revision ?? 0}:${data.learning_revision ?? 0}` };
}
