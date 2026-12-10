import { canRunAiJob, aiTemporarilyUnavailable } from "./ai-capabilities";
import { foldLinkedConversationReplies } from "./project-correspondence";
import { refreshProjectOverview } from "./project-workspace";
import { createSupabaseAdmin } from "./supabase-admin";
import type { DrainResult } from "./background-drain/runner";

const QUEUE_UNAVAILABLE = "Project reply queue unavailable";
const DRAIN_WORKERS = 3;
const DRAIN_LIMIT = 12;

/**
 * The project-replies drain (ADR-0004): folds new replies in linked project conversations into their projects
 * shortly after they arrive. A few workers claim jobs in parallel; a failed job is already rescheduled by
 * `refreshNextProjectReply`, so it is logged and the pass continues. Only an unreachable queue fails the pass.
 */
export async function drainProjectReplies(signal?: AbortSignal): Promise<DrainResult> {
  let started = 0;
  let processed = 0;
  let unavailable: unknown = null;
  const worker = async () => {
    while (!signal?.aborted && !unavailable && started < DRAIN_LIMIT) {
      started++;
      try {
        if (!await refreshNextProjectReply()) return;
        processed++;
      } catch (error) {
        if (error instanceof Error && error.message === QUEUE_UNAVAILABLE) { unavailable = error; return; }
        processed++;
        console.error("[project-replies] Project reply refresh failed", { message: error instanceof Error ? error.message : "unknown" });
      }
    }
  };
  await Promise.all(Array.from({ length: DRAIN_WORKERS }, worker));
  if (unavailable && !processed) throw unavailable;
  return { processed };
}

/** Whether a durable refresh is waiting or running for this project, so a reader need not start its own fold. */
export async function projectReplyRefreshQueued(userId: string, projectId: string, db = createSupabaseAdmin()) {
  const { data, error } = await db.from("project_reply_refresh_jobs").select("project_id")
    .eq("user_id", userId).eq("project_id", projectId).lt("attempts", 6).maybeSingle();
  return !error && Boolean(data);
}

export async function refreshNextProjectReply(db = createSupabaseAdmin()) {
  if (await aiTemporarilyUnavailable()) return 0;
  const claim = await db.rpc("om_claim_project_reply_refresh");
  if (claim.error) throw new Error(QUEUE_UNAVAILABLE);
  const job = claim.data?.[0];
  if (!job) return 0;
  try {
    if (await canRunAiJob(job.user_id, job.arrival_at, db)) {
      const [workspace, updates] = await Promise.all([
        db.from("workspace_settings").select("locale_preference").eq("user_id", job.user_id).maybeSingle(),
        db.from("manager_proactive_settings").select("locale").eq("user_id", job.user_id).maybeSingle(),
      ]);
      if (workspace.error || updates.error) throw new Error("Project language unavailable");
      const preference = workspace.data?.locale_preference;
      const language = preference && preference !== "auto" ? preference : updates.data?.locale;
      const locale = language === "ja" || language === "zh-CN" ? language : "en";
      const result = await foldLinkedConversationReplies(job.user_id, job.project_id, locale, true);
      if (result === "stale") throw new Error("Concurrent project revision");
      if (result === "saved_with_overview") await refreshProjectOverview(job.user_id, job.project_id, locale);
    }
    const settled = await db.from("project_reply_refresh_jobs").delete().eq("project_id", job.project_id)
      .eq("user_id", job.user_id).eq("lease", job.lease).eq("revision", job.revision);
    if (settled.error) throw new Error("Could not settle project reply");
  } catch (error) {
    const retry = await db.from("project_reply_refresh_jobs").update({ available_at: new Date(Date.now() + 60_000 * job.attempts).toISOString() })
      .eq("project_id", job.project_id).eq("user_id", job.user_id).eq("lease", job.lease).eq("revision", job.revision);
    if (retry.error) throw new Error("Could not schedule project reply retry");
    throw error;
  } finally {
    const released = await db.from("project_reply_refresh_jobs").update({ lease: null, lease_until: null })
      .eq("project_id", job.project_id).eq("user_id", job.user_id).eq("lease", job.lease);
    if (released.error) throw new Error("Could not release project reply lease");
  }
  return 1;
}
