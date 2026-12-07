import {canonicalSuggestionId} from "./suggestion-identity";
import { createSupabaseAdmin } from "./supabase-admin";
import { getReviewPacket } from "./review-store";
import type { ApprovalKind, ApprovalList } from "@/lib/approval-inbox";

type Db = ReturnType<typeof createSupabaseAdmin>;
const views = new Set(["attention", "suggestions", "suggested", "later", "history"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class ApprovalInputError extends Error {}
export async function listApprovalInbox(
  userId: string,
  params: URLSearchParams,
  db: Db = createSupabaseAdmin(),
): Promise<ApprovalList> {
  const view = params.get("view") ?? "attention";
  const cursor = params.get("cursor") ?? "0";
  if (!views.has(view) || !/^\d{1,8}$/.test(cursor))
    throw new ApprovalInputError("Invalid approval view or cursor.");
  const search = params.get("search") ?? "";
  const type = params.get("type") ?? "";
  if (search.length > 200 || type.length > 80)
    throw new ApprovalInputError("Filter is too long.");
  const destination = params.get("destination");
  if (destination && !["relationships", "work", "knowledge", "inbox"].includes(destination)) throw new ApprovalInputError("Invalid review destination.");
  const { data, error } = await db.rpc(destination ? "om_contextual_review_list" : "om_approval_list", {
    ...(destination ? { p_destination: destination } : {}),
    p_user_id: userId,
    p_view: view,
    p_search: search,
    p_type: type,
    p_offset: Number(cursor),
    p_limit: 30,
  });
  if (error) throw new Error(error.message);
  const result = data as Omit<ApprovalList, "nextCursor">;
  return {
    ...result,
    nextCursor:
      Number(cursor) + result.items.length < result.total
        ? String(Number(cursor) + result.items.length)
        : null,
  };
}
export async function getApprovalDetail(
  userId: string,
  kind: string,
  id: string,
  db: Db = createSupabaseAdmin(),
) {
  if (!uuid.test(id) || !["proposal", "email_reply"].includes(kind))
    throw new ApprovalInputError("Invalid approval.");
  if(kind==="proposal")id=await canonicalSuggestionId(userId,id,db);
  const { data: meta, error } = await db
    .from("approval_queue_state")
    .select("snapshot,dismissal_reason,snoozed_until,updated_at")
    .eq("user_id", userId)
    .eq("kind", kind)
    .eq("item_id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const { data: item, error: itemError } = await db
    .from("approval_queue_items")
    .select("*")
    .eq("user_id", userId)
    .eq("kind", kind)
    .eq("id", id)
    .maybeSingle();
  if (itemError) throw new Error(itemError.message);
  if (!item) throw new ApprovalInputError("Approval not found.");
  if (kind === "proposal")
    return { item, proposal: await getReviewPacket(userId, id, db), meta };
  const { data: draft, error: draftError } = await db
    .from("email_drafts")
    .select(
      "id,message_id,subject,suggested_reply,summary,state,updated_at,stale_reason,revision_count,reply_language,to_email,to_emails,cc_emails,bcc_emails",
    )
    .eq("user_id", userId)
    .eq("id", id)
    .eq("draft_kind", "reply")
    .maybeSingle();
  if (draftError) throw new Error(draftError.message);
  if (!draft) throw new ApprovalInputError("Draft not found.");
  return { item, draft, meta };
}
type ApprovalActionItem = {
  kind: ApprovalKind;
  id: string;
  updatedAt: string;
  queueUpdatedAt: string | null;
};
export async function batchApprovalAction(
  userId: string,
  input: unknown,
  db: Db = createSupabaseAdmin(),
) {
  const value = input as {
    action?: string;
    destination?: string;
    until?: string;
    items?: ApprovalActionItem[];
  } | null;
  if (
    !value ||
    !["dismiss", "snooze"].includes(value.action ?? "") ||
    !Array.isArray(value.items) ||
    !value.items.length ||
    value.items.length > 100
  )
    throw new ApprovalInputError(
      "Select between 1 and 100 requests to dismiss or snooze.",
    );
  if (
    value.action === "snooze" &&
    (!value.until ||
      !Number.isFinite(Date.parse(value.until)) ||
      Date.parse(value.until) <= Date.now())
  )
    throw new ApprovalInputError("Choose a future time.");
  for (const item of value.items) {
    if (
      !item ||
      !uuid.test(item.id) ||
      !["proposal", "email_reply"].includes(item.kind) ||
      !Number.isFinite(Date.parse(item.updatedAt)) ||
      (item.queueUpdatedAt !== null &&
        !Number.isFinite(Date.parse(item.queueUpdatedAt)))
    )
      throw new ApprovalInputError(
        "An approval version is missing or invalid. Refresh and retry.",
      );
  }
  const outcomes = [];
  for (const item of value.items) {
    if(value.destination && !["relationships","work","knowledge","inbox"].includes(value.destination)) throw new ApprovalInputError("Invalid review destination.");
    const scoped = value.action === "snooze" && !!value.destination;
    const { data, error } = await db.rpc(scoped ? "om_snooze_contextual_review" : "om_approval_action", {
      ...(scoped ? {p_destination:value.destination} : {p_action:value.action}),
      p_user_id: userId,
      p_kind: item.kind,
      p_id: item.id,
      p_expected: item.updatedAt,
      p_queue_expected: item.queueUpdatedAt,
      p_until: value.until ?? null,
    });
    outcomes.push({
      ...item,
      ...(error
        ? { outcome: "failed", error: "Could not update this request. Retry." }
        : (data as { outcome: string })),
    });
  }
  return { outcomes };
}
export function approvalError(error: unknown) {
  return {
    body: {
      error:
        error instanceof ApprovalInputError
          ? error.message
          : "Could not load or update approvals. Please retry.",
    },
    status: error instanceof ApprovalInputError ? 400 : 500,
  };
}
