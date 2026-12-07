import { AsyncLocalStorage } from "node:async_hooks";
export const emailWorkJobContext = new AsyncLocalStorage<string>();
import { randomUUID } from "node:crypto";
import type { AgentEmailWorkspaceProposalResult } from "@/lib/types";
import type { SupabaseLike } from "./email-work-job-queue";

/** A durable context budget shared by every trigger, page load and model fallback. */
export async function runBoundedEmailAnalysis(
  db: SupabaseLike,
  userId: string,
  messageId: string,
  contextKey: string,
  invoke: (reserve: () => Promise<void>) => Promise<AgentEmailWorkspaceProposalResult>,
) {
  if (!db.rpc) throw new Error("Email analysis requires durable inference accounting.");
  const scope = () => db.from("email_work_analysis_attempts").select("response")
    .eq("user_id", userId).eq("message_id", messageId).eq("context_key", contextKey);
  const { data: cached, error } = await scope().maybeSingle();
  if (error) throw new Error(error.message);
  if (cached?.response) {
    // A stored answer is reused without calling the model, so a prompt change does not reach this message.
    console.info(`[email-work] analysis_cached ${JSON.stringify({ messageId })}`);
    return cached.response as AgentEmailWorkspaceProposalResult;
  }
  const token = randomUUID();
  let reservations=0;
  const reserve = async () => {
    const { data, error } = await db.rpc!("om_reserve_email_work_attempt", {
      p_user: userId, p_message: messageId, p_context: contextKey, p_owner: token,
    });
    if (error) throw new Error(error.message);
    if (data === "exhausted") throw new Error("EMAIL_WORK_ATTEMPTS_EXHAUSTED");
    if (data !== "reserved") throw new Error("LLM_BLOCKED: analysis_in_progress");
    reservations++;
  };
  let response: AgentEmailWorkspaceProposalResult | undefined;
  let capacityWait=false;
  try {
    response = await invoke(reserve);
    return response;
  } catch(error){
    capacityWait=error instanceof Error&&/^LLM_BLOCKED: (capacity_wait|rate_limited|capacity_request_too_large)$/.test(error.message);
    throw error;
  } finally {
    if(capacityWait&&reservations){
      const {data:owned,error:readError}=await db.from("email_work_analysis_attempts").select("attempts").eq("user_id",userId).eq("message_id",messageId).eq("context_key",contextKey).eq("owner_token",token).maybeSingle();
      if(readError)throw new Error("Could not settle email capacity accounting.");
      if(owned){const {error:refundError}=await db.from("email_work_analysis_attempts").update({attempts:Math.max(0,owned.attempts-reservations)}).eq("user_id",userId).eq("message_id",messageId).eq("context_key",contextKey).eq("owner_token",token).eq("attempts",owned.attempts);if(refundError)throw new Error("Could not settle email capacity accounting.");}
    }
    const { error } = await db.from("email_work_analysis_attempts")
      .update({ active_until: null, ...(response ? { response } : {}), updated_at: new Date().toISOString() })
      .eq("user_id", userId).eq("message_id", messageId).eq("context_key", contextKey).eq("owner_token", token);
    if (error) throw new Error("Could not settle email analysis accounting.");
  }
}