import { createSupabaseAdmin } from "./supabase-admin";
import { extractEmailAddress } from "./email-routing";
import { EmailServiceNotFoundError } from "./email-service-types";

type DB = ReturnType<typeof createSupabaseAdmin>;
type SenderRow = { sender?: string | null; normalized_from_email?: string | null };

/** The address a sender's profile is kept under. */
export function senderProfileAddress(row: SenderRow) {
  return (row.normalized_from_email || extractEmailAddress(row.sender ?? "") || row.sender || "").trim().toLowerCase();
}

/**
 * Whether the user asked for this sender's mail to be read with AI. Newsletters and other bulk
 * mail are otherwise triaged by rules alone and never become Updates.
 */
export async function senderReadsWithAi(userId: string, row: SenderRow, db: DB = createSupabaseAdmin()) {
  const address = senderProfileAddress(row);
  if (!address) return false;
  const { data, error } = await db.from("email_sender_profiles")
    .select("read_with_ai")
    .eq("user_id", userId)
    .eq("identity_type", "sender")
    .eq("identity_value", address)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean((data as { read_with_ai?: boolean } | null)?.read_with_ai);
}

/** Senders whose mail is read with AI, for Settings. */
export async function listReadWithAiSenders(userId: string, db: DB = createSupabaseAdmin()) {
  const { data, error } = await db.from("email_sender_profiles")
    .select("identity_value,updated_at")
    .eq("user_id", userId)
    .eq("identity_type", "sender")
    .eq("read_with_ai", true)
    .order("identity_value");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ identity_value: string }>).map(row => row.identity_value);
}

async function saveReadWithAi(userId: string, address: string, enabled: boolean, db: DB) {
  const { error } = await db.from("email_sender_profiles").upsert(
    { user_id: userId, identity_type: "sender", identity_value: address, read_with_ai: enabled, updated_at: new Date().toISOString() },
    { onConflict: "user_id,identity_type,identity_value" },
  );
  if (error) throw new Error(error.message);
}

/**
 * "Read mail from this sender with AI", from one of their messages. The message itself is
 * triaged again, so the change shows on the email the user is looking at.
 */
export async function readSenderWithAi(userId: string, messageId: string, db: DB = createSupabaseAdmin()) {
  const { data, error } = await db.from("email_messages")
    .select("sender,normalized_from_email")
    .eq("user_id", userId)
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new EmailServiceNotFoundError("Email message not found.");
  const sender = senderProfileAddress(data);
  // Settings can only stop a sender up to this length (an email address is at most 320 characters).
  if (!sender || sender.length > 320) throw new EmailServiceNotFoundError("This email has no sender address.");
  await saveReadWithAi(userId, sender, true, db);
  const { enqueueEmailTriageJob } = await import("./email-triage");
  const { enqueued, duplicate } = await enqueueEmailTriageJob(userId, messageId, "inbound", db);
  return { sender, retriaged: enqueued || (duplicate && await triageJobIsPending(userId, messageId, db)) };
}

/**
 * A pending job has not read the sender's settings yet, so it picks up the change. A running
 * one already has, so the email keeps its sorting and only new mail is read with AI.
 */
async function triageJobIsPending(userId: string, messageId: string, db: DB) {
  const { data, error } = await db.from("email_triage_jobs")
    .select("status")
    .eq("user_id", userId)
    .eq("message_id", messageId)
    .eq("status", "pending")
    .limit(1);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** Stop reading a sender's mail with AI; their next bulk mail is triaged by rules again. */
export async function stopReadingSenderWithAi(userId: string, address: string, db: DB = createSupabaseAdmin()) {
  const sender = address.trim().toLowerCase();
  if (!sender) throw new EmailServiceNotFoundError("No sender address.");
  const { error } = await db.from("email_sender_profiles")
    .update({ read_with_ai: false, updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("identity_type", "sender")
    .eq("identity_value", sender);
  if (error) throw new Error(error.message);
  return { sender };
}
