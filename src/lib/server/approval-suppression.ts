import type { SupabaseClient } from "@supabase/supabase-js";
export async function isApprovalSuppressed(
  db: Pick<SupabaseClient, "from">,
  userId: string,
  kind: "proposal" | "email_reply",
  identity: string,
  messageId: string | null,
  sourceId?: string,
) {
  const client = db as SupabaseClient;
  if (typeof client.rpc !== "function") return false;
  const { data, error } = await client.rpc("om_approval_is_suppressed", {
    p_user_id: userId,
    p_kind: kind,
    p_identity: identity,
    p_message_id: messageId,
    p_source_id: sourceId ?? null,
  });
  if (error) throw new Error(error.message);
  return data === true;
}
