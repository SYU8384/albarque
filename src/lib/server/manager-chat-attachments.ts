import type { CalendarReviewAttachment } from "@/lib/calendar-intake-attachments";
import { validateCalendarIntakeRequest } from "./calendar-intake";
import { createSupabaseAdmin } from "./supabase-admin";
import { readCalendarDocuments } from "./calendar-review-documents";
export function validateManagerChatAttachments(value: unknown): CalendarReviewAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 3) throw new Error("CHAT_INVALID_INPUT");
  const images = value.filter(file => typeof file?.contentType === "string" && file.contentType.startsWith("image/"));
  const documents = value.filter(file => typeof file?.contentType !== "string" || !file.contentType.startsWith("image/"));
  try {
    const parsed = validateCalendarIntakeRequest({ messages: [{ role: "user", content: "Read supplied attachments." }], images, documents, drafts: [], timeZone: "UTC", locale: "en" });
    return [...parsed.images.map(image => ({ ...image, contentType: /^data:([^;]+)/.exec(image.dataUrl)![1] })), ...(parsed.documents ?? [])];
  } catch { throw new Error("CHAT_INVALID_INPUT"); }
}
export async function previousUpdateAttachments(userId: string, conversationId: string, messageId: string, db = createSupabaseAdmin()) {
  const { data, error } = await db.from("manager_chat_runs").select("payload")
    .eq("user_id", userId).eq("conversation_id", conversationId).eq("payload->>replyToMessageId", messageId)
    .order("created_at", { ascending: false }).limit(3);
  if (error) throw new Error("Could not load prior update attachments.");
  const unique = new Map<string, CalendarReviewAttachment>();
  for (const row of data ?? []) for (const file of validateManagerChatAttachments(row.payload?.chatAttachments)) {
    const key = file.contentType + ":" + file.dataUrl;
    if (!unique.has(key)) unique.set(key, file);
  }
  return [...unique.values()].slice(0, 3);
}

export async function managerAttachmentEvidence(files: CalendarReviewAttachment[]) {
  const documents = await readCalendarDocuments(files.filter(file => !file.contentType.startsWith("image/")));
  return { documents, images: files.filter(file => file.contentType.startsWith("image/")) };
}