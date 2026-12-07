import { createSupabaseAdmin } from "./supabase-admin";

type Db = ReturnType<typeof createSupabaseAdmin>;

/**
 * Restarts the owner's automatic AI work (activity updates, sorting mail)
 * after it paused itself following five failures in a row. On a hosted server
 * an administrator did this; in a local install the owner does, once the cause
 * (usually the AI provider) is fixed. A workflow that is running right now is
 * left alone and counted as busy.
 */
export async function resumePausedWorkflows(userId: string, db: Db = createSupabaseAdmin()) {
  const { data, error } = await db
    .from("llm_automatic_workflows")
    .select("workflow,paused_at")
    .eq("user_id", userId)
    .not("paused_at", "is", null);
  if (error) throw new Error(`Could not read paused work: ${error.message}`);
  let resumed = 0, busy = 0;
  for (const row of (data ?? []) as Array<{ workflow: string; paused_at: string }>) {
    const { data: done, error: resumeError } = await db.rpc("om_resume_automatic_workflow", {
      p_user: userId, p_workflow: row.workflow, p_paused_at: row.paused_at, p_actor: userId,
    });
    if (resumeError) throw new Error(`Could not resume ${row.workflow}: ${resumeError.message}`);
    if (done) resumed += 1; else busy += 1;
  }
  return { resumed, busy };
}
