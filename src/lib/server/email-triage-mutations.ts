import {
  normalizeStoredDisposition,
  normalizeTriageFlags,
  normalizeTriageQueue,
} from "@/lib/triage-decision";
import { syncDraftFreshnessAfterTriage } from "./email-draft-freshness";
import type {
  EmailTriageDisposition,
  EmailTriagePatch,
  EmailTriagePriority,
  EmailTriageQueue,
  EmailTriageSource,
  EmailTriageUserLockedField,
} from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import type {
  SupabaseLike,
  EmailMessageTriageRow,
  EmailTriageClassification,
} from "./email-triage-types";
import { EmailTriageConflictError } from "./email-triage-types";
import {
  ensureDefaultEmailLabels,
  getEmailLabelIdsForSlugs,
  hydrateEmailLabelsForMessages,
} from "./email-triage-label-store";
import {
  legacyToTriageV2,
  buildEmailTriageFromRow,
} from "./email-triage-classification";
import {
  normalizeLockedFields,
  uniqueStringArray,
} from "./email-triage-message";

export async function applyEmailTriageUpdate(
  userId: string,
  messageId: string,
  input: EmailTriagePatch,
  actor: EmailTriageSource = "user",
  db: SupabaseLike = createSupabaseAdmin(),
): Promise<EmailMessageTriageRow> {
  const patch = await normalizeEmailTriagePatch(userId, input, db);
  const changesStatus = "queue" in patch || "disposition" in patch;

  if (typeof db.rpc === "function") {
    const rpcResult = await db.rpc("om_apply_email_triage_update", {
      p_user_id: userId,
      p_message_id: messageId,
      p_patch: patch,
      p_actor: actor,
    });
    if (rpcResult) {
      const { data, error } = rpcResult;
      if (error || !data) {
        if (error?.message?.includes("[conflict]")) {
          throw new EmailTriageConflictError(
            "This message changed. Refresh Inbox and try again.",
          );
        }
        throw new Error(error?.message ?? "Email message not found.");
      }
      if (changesStatus) await runUserDraftFreshnessSync(userId, messageId, actor, db);
      return data as EmailMessageTriageRow;
    }
    if (process.env.NODE_ENV !== "test") {
      // Supabase clients always return a result; this guard keeps custom adapters fail-closed.
      if (!rpcResult) {
        throw new EmailTriageConflictError(
          "This message changed. Refresh Inbox and try again.",
        );
      }
    }
  }

  const updated = await fallbackApplyEmailTriageUpdate(
    userId,
    messageId,
    patch,
    actor,
    db,
  );
  if (changesStatus) await runUserDraftFreshnessSync(userId, messageId, actor, db);
  return updated;
}

export async function runUserDraftFreshnessSync(
  userId: string,
  messageId: string,
  actor: EmailTriageSource,
  db: SupabaseLike,
) {
  if (actor !== "user") return;
  try {
    await syncDraftFreshnessAfterTriage(userId, messageId, db);
  } catch (error) {
    console.error("[email-triage] draft freshness sync failed", {
      messageId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function normalizeEmailTriagePatch(
  userId: string,
  input: EmailTriagePatch,
  db: SupabaseLike,
) {
  const patch: Record<string, unknown> = {};
  if (input.triageLabel) {
    const mapped = legacyToTriageV2(
      input.triageLabel,
      input.triagePriority,
      "user",
    );
    patch.queue = mapped.queue;
    patch.disposition = mapped.disposition;
    patch.flags = mapped.flags;
    patch.reason = mapped.reason;
  }
  if (input.triagePriority) patch.priority = input.triagePriority;
  if (input.queue) patch.queue = normalizeTriageQueue(input.queue);
  if (input.priority) patch.priority = input.priority;
  if (input.disposition)
    patch.disposition = normalizeStoredDisposition(input.disposition);
  if (input.flags) patch.flags = normalizeTriageFlags(input.flags);
  if (input.dueAt !== undefined) patch.dueAt = input.dueAt;
  if (input.confidence !== undefined) patch.confidence = input.confidence;
  if (input.reason !== undefined) patch.reason = input.reason;
  if (input.resetLockedFields)
    patch.resetLockedFields = normalizeLockedFields(input.resetLockedFields);
  if (input.expectedUpdatedAt !== undefined)
    patch.expectedUpdatedAt = input.expectedUpdatedAt;
  if (Array.isArray(input.addLabelIds))
    patch.addLabelIds = uniqueStringArray(input.addLabelIds);
  if (Array.isArray(input.removeLabelIds))
    patch.removeLabelIds = uniqueStringArray(input.removeLabelIds);
  if (Array.isArray(input.clearLabelIds))
    patch.clearLabelIds = uniqueStringArray(input.clearLabelIds);
  if (Array.isArray(input.suggestLabelIds))
    patch.suggestLabelIds = uniqueStringArray(input.suggestLabelIds);
  if (Array.isArray(input.acceptSuggestedLabelIds))
    patch.acceptSuggestedLabelIds = uniqueStringArray(
      input.acceptSuggestedLabelIds,
    );
  if (Array.isArray(input.dismissSuggestedLabelIds))
    patch.dismissSuggestedLabelIds = uniqueStringArray(
      input.dismissSuggestedLabelIds,
    );
  if (Array.isArray(input.clearDismissedLabelIds))
    patch.clearDismissedLabelIds = uniqueStringArray(
      input.clearDismissedLabelIds,
    );

  if (
    input.triageLabel &&
    legacyToTriageV2(input.triageLabel).labelSlugs.length > 0
  ) {
    await ensureDefaultEmailLabels(userId, db);
    const labelIds = await getEmailLabelIdsForSlugs(
      userId,
      legacyToTriageV2(input.triageLabel).labelSlugs,
      db,
    );
    if (labelIds.length > 0) {
      patch.addLabelIds = Array.from(
        new Set([
          ...((patch.addLabelIds as string[] | undefined) ?? []),
          ...labelIds,
        ]),
      );
    }
  }

  return patch;
}

async function fallbackReconcileEmailMessageLabels(
  userId: string,
  messageId: string,
  patch: Record<string, unknown>,
  actor: EmailTriageSource,
  db: SupabaseLike,
) {
  const table = db.from("email_message_labels");
  const confidence = patch.confidence as number | null | undefined;
  const reason = String(patch.reason ?? "");

  if (Array.isArray(patch.addLabelIds)) {
    for (const labelId of patch.addLabelIds as string[]) {
      await table
        .upsert(
          {
            user_id: userId,
            message_id: messageId,
            label_id: labelId,
            source: actor,
            confidence: confidence ?? null,
            reason,
            assignment_state: "applied",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "message_id,label_id" },
        )
        .select()
        .single();
    }
  }

  if (Array.isArray(patch.suggestLabelIds)) {
    for (const labelId of patch.suggestLabelIds as string[]) {
      const { data: existing } = await table
        .select("assignment_state")
        .eq("user_id", userId)
        .eq("message_id", messageId)
        .eq("label_id", labelId)
        .maybeSingle();
      if (
        existing &&
        (existing as { assignment_state?: string }).assignment_state ===
          "dismissed"
      )
        continue;
      await table
        .upsert(
          {
            user_id: userId,
            message_id: messageId,
            label_id: labelId,
            source: actor,
            confidence: confidence ?? null,
            reason,
            assignment_state: "suggested",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "message_id,label_id" },
        )
        .select()
        .single();
    }
  }

  if (Array.isArray(patch.acceptSuggestedLabelIds)) {
    for (const labelId of patch.acceptSuggestedLabelIds as string[]) {
      await table
        .update({
          assignment_state: "applied",
          source: "user",
          decided_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("message_id", messageId)
        .eq("label_id", labelId)
        .eq("assignment_state", "suggested");
    }
  }

  if (Array.isArray(patch.dismissSuggestedLabelIds)) {
    for (const labelId of patch.dismissSuggestedLabelIds as string[]) {
      await table
        .update({
          assignment_state: "dismissed",
          source: "user",
          decided_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("message_id", messageId)
        .eq("label_id", labelId)
        .in("assignment_state", ["applied", "suggested"]);
    }
  }

  if (Array.isArray(patch.clearDismissedLabelIds)) {
    for (const labelId of patch.clearDismissedLabelIds as string[]) {
      const deleteChain = (
        table as unknown as { delete?: () => unknown }
      ).delete?.();
      if (
        deleteChain &&
        typeof (
          deleteChain as { eq?: (column: string, value: unknown) => unknown }
        ).eq === "function"
      ) {
        let chain = deleteChain as {
          eq: (column: string, value: unknown) => unknown;
        };
        chain = chain.eq("user_id", userId) as typeof chain;
        chain = chain.eq("message_id", messageId) as typeof chain;
        chain = chain.eq("label_id", labelId) as typeof chain;
        await chain.eq("assignment_state", "dismissed");
      }
    }
  }

  if (Array.isArray(patch.clearLabelIds)) {
    for (const labelId of patch.clearLabelIds as string[]) {
      const deleteChain = (
        table as unknown as { delete?: () => unknown }
      ).delete?.();
      if (
        deleteChain &&
        typeof (
          deleteChain as { eq?: (column: string, value: unknown) => unknown }
        ).eq === "function"
      ) {
        let chain = deleteChain as {
          eq: (column: string, value: unknown) => unknown;
        };
        chain = chain.eq("user_id", userId) as typeof chain;
        chain = chain.eq("message_id", messageId) as typeof chain;
        chain = chain.eq("label_id", labelId) as typeof chain;
        chain = chain.eq("assignment_state", "applied") as typeof chain;
        await (
          chain as unknown as {
            in: (column: string, values: string[]) => Promise<unknown>;
          }
        ).in("source", ["agent", "fallback"]);
      }
    }
  }

  if (Array.isArray(patch.removeLabelIds)) {
    for (const labelId of patch.removeLabelIds as string[]) {
      await table
        .update({
          assignment_state: "dismissed",
          source: "user",
          decided_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("message_id", messageId)
        .eq("label_id", labelId)
        .in("assignment_state", ["applied", "suggested"]);
    }
  }
}

async function fallbackApplyEmailTriageUpdate(
  userId: string,
  messageId: string,
  patch: Record<string, unknown>,
  actor: EmailTriageSource,
  db: SupabaseLike,
) {
  const { data: before, error: beforeError } = await db
    .from("email_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .single();
  if (beforeError || !before)
    throw new Error(beforeError?.message ?? "Email message not found.");
  const row = before as EmailMessageTriageRow;
  if (
    patch.expectedUpdatedAt &&
    row.triage_updated_at &&
    patch.expectedUpdatedAt !== row.triage_updated_at
  ) {
    throw new EmailTriageConflictError(
      "This message changed. Refresh Inbox and try again.",
    );
  }

  const labelsMutable =
    actor === "user" ||
    !normalizeLockedFields(row.triage_user_locked_fields).includes("labels");
  if (labelsMutable) {
    await fallbackReconcileEmailMessageLabels(
      userId,
      messageId,
      patch,
      actor,
      db,
    );
  }

  const labels = await hydrateEmailLabelsForMessages(userId, [messageId], db);
  const current = buildEmailTriageFromRow(row, labels.get(messageId) ?? []);
  const locked = current.userLockedFields;

  const next: EmailTriageClassification = {
    queue:
      actor === "user" || !locked.includes("queue")
        ? ((patch.queue as EmailTriageQueue | undefined) ?? current.queue)
        : current.queue,
    priority:
      actor === "user" || !locked.includes("priority")
        ? ((patch.priority as EmailTriagePriority | undefined) ??
          current.priority)
        : current.priority,
    disposition:
      actor === "user" || !locked.includes("disposition")
        ? ((patch.disposition as EmailTriageDisposition | undefined) ??
          current.disposition)
        : current.disposition,
    flags:
      actor === "user" || !locked.includes("flags")
        ? normalizeTriageFlags(
            (patch.flags as string[] | undefined) ?? current.flags,
          )
        : current.flags,
    dueAt:
      actor === "user" || !locked.includes("due_at")
        ? Object.prototype.hasOwnProperty.call(patch, "dueAt")
          ? (patch.dueAt as string | null | undefined)
          : current.dueAt
        : current.dueAt,
    confidence:
      (patch.confidence as number | null | undefined) ?? current.confidence,
    reason: String(patch.reason ?? current.reason),
    summary: current.summary,
    suggestedAction: current.suggestedAction,
    source: actor,
    labelSlugs: current.labels.map((label) => label.slug),
  };
  const userLockedFields =
    actor === "user"
      ? (Array.from(
          new Set([
            ...locked,
            ...(patch.queue ? ["queue"] : []),
            ...(patch.priority ? ["priority"] : []),
            ...(patch.disposition ? ["disposition"] : []),
            ...(patch.flags ? ["flags"] : []),
            ...(patch.dueAt !== undefined ? ["due_at"] : []),
            // Phase 2: do not add 'labels' to locked fields for new edits.
          ]),
        ) as EmailTriageUserLockedField[])
      : locked;
  const update = {
    triage_queue: next.queue,
    triage_priority: next.priority,
    triage_disposition: next.disposition,
    triage_flags: next.flags,
    triage_due_at: next.dueAt ?? null,
    triage_confidence: next.confidence ?? null,
    triage_reason: next.reason,
    triage_source: actor,
    triage_user_locked_fields: userLockedFields,
    triage_version: 2,
    triage_updated_at: new Date().toISOString(),
  };
  const { data, error } = await db
    .from("email_messages")
    .update(update)
    .eq("user_id", userId)
    .eq("id", messageId)
    .select("*")
    .single();
  if (error || !data)
    throw new Error(error?.message ?? "Could not update email triage.");
  return data as EmailMessageTriageRow;
}
