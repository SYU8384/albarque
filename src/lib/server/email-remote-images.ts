import { createSupabaseAdmin } from "./supabase-admin";
import { extractEmailAddress } from "./email-routing";
import { EmailServiceNotFoundError } from "./email-service-types";

type DB = ReturnType<typeof createSupabaseAdmin>;

/** `true` shows remote images, `false` hides them, `"auto"` decides per sender. */
export type RemoteImagePolicy = boolean | "auto";

type ImageRow = {
  sender?: string | null;
  normalized_from_email?: string | null;
  direction?: string | null;
  triage_disposition?: string | null;
};

type SenderProfile = {
  identity_value: string;
  spam_marks: number | null;
  not_spam_marks: number | null;
  replies_sent: number | null;
  work_created: number | null;
  relationship_id: string | null;
  show_remote_images: boolean | null;
};

export function remoteImagePolicyFromQuery(value: string | null): RemoteImagePolicy {
  return value === "hide" ? false : value === "show" ? true : "auto";
}

export function imageSenderAddress(row: ImageRow) {
  return (row.normalized_from_email || extractEmailAddress(row.sender ?? "") || row.sender || "").trim().toLowerCase();
}

/** A sender the user has dealt with: replied to, saved as a contact, rescued from spam, or chose to trust. */
function trustedSender(profile: SenderProfile | undefined) {
  if (!profile || (profile.spam_marks ?? 0) > (profile.not_spam_marks ?? 0)) return false;
  return Boolean(
    profile.show_remote_images ||
    profile.relationship_id ||
    (profile.replies_sent ?? 0) > 0 ||
    (profile.not_spam_marks ?? 0) > 0 ||
    (profile.work_created ?? 0) > 0,
  );
}

/**
 * Decides, for each message, whether its remote images load. Remote images tell the sender when
 * and where mail was opened, so in "auto" they load only for mail the user sent and for senders
 * they know, and never for spam.
 */
export async function remoteImageDecider(
  userId: string,
  rows: readonly ImageRow[],
  policy: RemoteImagePolicy,
  db: DB,
): Promise<(row: ImageRow) => boolean> {
  if (policy !== "auto") return () => policy;
  const senders = [...new Set(rows.filter((row) => row.direction !== "outgoing").map(imageSenderAddress).filter(Boolean))];
  const profiles = new Map<string, SenderProfile>();
  if (senders.length) {
    const { data, error } = await db.from("email_sender_profiles")
      .select("identity_value,spam_marks,not_spam_marks,replies_sent,work_created,relationship_id,show_remote_images")
      .eq("user_id", userId)
      .eq("identity_type", "sender")
      .in("identity_value", senders);
    if (error) throw new Error(error.message);
    for (const profile of (data ?? []) as SenderProfile[]) profiles.set(profile.identity_value, profile);
  }
  return (row) => row.direction === "outgoing" ||
    (row.triage_disposition !== "spam" && trustedSender(profiles.get(imageSenderAddress(row))));
}

/** "Always show images from this sender", from one of their messages. */
export async function alwaysShowSenderImages(userId: string, messageId: string, db: DB = createSupabaseAdmin()) {
  const { data, error } = await db.from("email_messages")
    .select("sender,normalized_from_email")
    .eq("user_id", userId)
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new EmailServiceNotFoundError("Email message not found.");
  const sender = imageSenderAddress(data);
  if (!sender) throw new EmailServiceNotFoundError("This email has no sender address.");
  const { error: saveError } = await db.from("email_sender_profiles").upsert(
    { user_id: userId, identity_type: "sender", identity_value: sender, show_remote_images: true, updated_at: new Date().toISOString() },
    { onConflict: "user_id,identity_type,identity_value" },
  );
  if (saveError) throw new Error(saveError.message);
  return { sender };
}
