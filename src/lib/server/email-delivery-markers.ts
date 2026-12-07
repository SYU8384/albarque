import type { EmailProvider } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import { bouncedDraftUpdate, complainedDraftUpdate, deliveredDraftUpdate } from "./email-draft-lifecycle";
import { applyEmailTriageUpdate } from "./email-triage-mutations";
import type { DraftWithMessageOwner, EmailSendAttemptRow } from "./email-service-types";

export async function markDraftDelivered(sentMessageId: string) {
  const supabase = createSupabaseAdmin();
  await markSendAttemptProviderResolved(sentMessageId, supabase);
  const transition = deliveredDraftUpdate();
  const { error } = await supabase
    .from("email_drafts")
    .update(transition.update)
    .eq("sent_message_id", sentMessageId)
    .in("state", transition.allowedCurrentStates);

  if (error) {
    console.error("[email-service] markDraftDelivered failed:", error.message);
  }
}

export async function markDraftBounced(sentMessageId: string, reason: string) {
  const supabase = createSupabaseAdmin();
  await markSendAttemptProviderResolved(sentMessageId, supabase);
  const transition = bouncedDraftUpdate(reason);
  const { data, error } = await supabase
    .from("email_drafts")
    .update(transition.update)
    .eq("sent_message_id", sentMessageId)
    .in("state", transition.allowedCurrentStates)
    .select("user_id,message_id")
    .maybeSingle();

  if (error) {
    console.error("[email-service] markDraftBounced failed:", error.message);
  }
  if (data?.user_id && data?.message_id) {
    await applyEmailTriageUpdate(
      data.user_id,
      data.message_id,
      { queue: "needs_reply", disposition: "inbox", reason: `Reply delivery failed: ${reason}` },
      "user",
      supabase
    );
  }
}

export async function markDraftComplained(sentMessageId: string, reason: string) {
  const supabase = createSupabaseAdmin();
  await markSendAttemptProviderResolved(sentMessageId, supabase);
  const transition = complainedDraftUpdate(reason);
  const { data, error } = await supabase
    .from("email_drafts")
    .update(transition.update)
    .eq("sent_message_id", sentMessageId)
    .in("state", transition.allowedCurrentStates)
    .select("user_id,message_id")
    .maybeSingle();

  if (error) {
    console.error("[email-service] markDraftComplained failed:", error.message);
  }
  if (data?.user_id && data?.message_id) {
    await applyEmailTriageUpdate(
      data.user_id,
      data.message_id,
      { queue: "needs_reply", disposition: "inbox", reason: `Reply delivery problem: ${reason}` },
      "user",
      supabase
    );
  }
}

export async function markConnectorComplained(userId: string, provider: EmailProvider) {
  const supabase = createSupabaseAdmin();
  const { error } = await supabase
    .from("email_connectors")
    .update({
      status: "complaint_received",
      last_error: "Spam complaint received from recipient.",
      updated_at: new Date().toISOString()
    })
    .eq("user_id", userId)
    .eq("provider", provider)
    .eq("status", "configured");

  if (error) {
    console.error("[email-service] markConnectorComplained failed:", error.message);
  }
}

export async function findDraftBySentMessageId(sentMessageId: string) {
  const supabase = createSupabaseAdmin();
  const attempt = await findSendAttemptByProviderMessageId(sentMessageId, supabase);
  if (attempt) {
    const { data, error } = await supabase
      .from("email_drafts")
      .select("*, email_messages:email_messages!email_drafts_message_id_fkey(user_id)")
      .eq("id", attempt.draft_id)
      .maybeSingle();

    if (!error && data) {
      return data as DraftWithMessageOwner;
    }
  }

  const { data, error } = await supabase
    .from("email_drafts")
    .select("*, email_messages:email_messages!email_drafts_message_id_fkey(user_id)")
    .eq("sent_message_id", sentMessageId)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return data as DraftWithMessageOwner;
}

export async function isSmtpSentMessageId(sentMessageId: string): Promise<boolean> {
  const attempt = await findSendAttemptByProviderMessageId(sentMessageId);
  if (attempt) {
    return attempt.send_method === "smtp";
  }
  const draft = await findDraftBySentMessageId(sentMessageId);
  return draft?.send_method === "smtp";
}

async function findSendAttemptByProviderMessageId(
  sentMessageId: string,
  db: ReturnType<typeof createSupabaseAdmin> = createSupabaseAdmin()
) {
  const { data, error } = await db
    .from("email_send_attempts")
    .select("*")
    .eq("provider_message_id", sentMessageId)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return data as EmailSendAttemptRow;
}

async function markSendAttemptProviderResolved(
  sentMessageId: string,
  db: ReturnType<typeof createSupabaseAdmin>
) {
  const { error } = await db
    .from("email_send_attempts")
    .update({
      status: "succeeded",
      error_class: null,
      error_message: null,
      updated_at: new Date().toISOString()
    })
    .eq("provider_message_id", sentMessageId)
    .in("status", ["unknown", "claimed", "sending"]);

  if (error) {
    console.error("[email-service] markSendAttemptProviderResolved failed:", error.message);
  }
}
