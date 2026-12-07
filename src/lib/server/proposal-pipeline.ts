import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeProposalIdentity } from "@/lib/proposal-integration";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import {
  bindSuggestionReferences,
  preserveSuggestionEdits,
  reserveSuggestionObservation,
  storeSuggestionObservationMutations,
  suggestionObservationKey,
} from "./suggestion-admission";
import { storePendingMutations } from "./workspace-mutation-store";

/**
 * Proposal admission pipeline: the one place where a set of proposed durable
 * mutations becomes canonical Proposal rows (ADR-0002). Both the chat
 * (Manager) path and the email path run through admitProposalCandidates;
 * callers supply only what genuinely differs — source linkage, extra batch
 * columns, and evidence rows.
 */

type SupabaseLike = Pick<SupabaseClient, "from"> & Partial<Pick<SupabaseClient, "rpc">>;

export type ProposalCandidate = {
  mutation: ProposedWorkspaceMutation;
  topicKey: string;
  /** Pre-observation identity used for suppression checks: `${kind}:${topicKey}`. */
  legacyIdentityKey: string;
  dependencyMutationIds: string[];
};

/** Existing canonical row as admission needs it; extra columns pass through to batchFields. */
export type ExistingProposalRow = {
  id: string;
  title: string;
  user_edited_fields?: string[] | null;
  canonicalized_at?: string | null;
  proposal_revision?: number | null;
} & Record<string, unknown>;

export type ProposalSourceDescriptor = {
  /** `system` is for server-derived suggestions about saved records (no email or chat source). */
  sourceType: "chat" | "email" | "system";
  /** Stable id of the originating source (chat turn id or email message id). */
  sourceId: string;
  /** Observation namespace for suggestionObservationKey, e.g. `chat:<turn>` / `email:<message>`. */
  observationScope: string;
  /** workspace_proposal_sources.source_key. */
  sourceKey: string;
  /** workspace_proposal_sources.source_label. */
  label: string;
  conversationKey?: string | null;
  senderIdentity?: string | null;
  emailMessageId?: string | null;
  /** Extra insert-only columns on the proposal batch row (e.g. source_message_id). */
  insertFields?: Record<string, unknown>;
};

export type AdmittedProposal = {
  original: ProposedWorkspaceMutation;
  mutation: ProposedWorkspaceMutation;
  proposalId: string;
  title: string;
  created: boolean;
};

export function proposalMutationTitle(mutation: ProposedWorkspaceMutation): string {
  switch (mutation.kind) {
    case "add_contact_tag": return mutation.contactTag.tagLabel;
    case "create_contact": return mutation.contact.label;
    case "update_contact": return mutation.patch.label ?? mutation.contactId;
    case "create_affiliation": return mutation.affiliation.title ?? "Affiliation";
    case "update_affiliation": return mutation.patch.title ?? mutation.affiliationId;
    case "create_opportunity": return mutation.opportunity.title;
    case "update_opportunity": return mutation.patch.title ?? mutation.opportunityId;
    case "create_task": return mutation.task.title;
    case "update_task": return mutation.patch.title ?? mutation.taskId;
    case "create_calendar_item": return mutation.calendarItem.title;
    case "update_calendar_item": return mutation.patch.title ?? mutation.calendarItemId;
    case "create_plan": return mutation.plan.title;
    case "update_plan": return mutation.patch.title ?? mutation.planId;
    case "create_note": return mutation.title;
    case "update_note": return mutation.patch.title ?? mutation.noteId;
    case "create_folder": return mutation.path;
    case "update_session": return mutation.title ?? mutation.sessionId;
  }
}

export function proposalMutationActionTitle(mutation: ProposedWorkspaceMutation) {
  const actions: Record<ProposedWorkspaceMutation["kind"], string> = {
    add_contact_tag: "Add relationship tag",
    create_contact: "Create relationship",
    update_contact: "Update relationship",
    create_affiliation: "Create affiliation",
    update_affiliation: "Update affiliation",
    create_opportunity: "Create opportunity",
    update_opportunity: "Update opportunity",
    create_task: "Create task",
    update_task: "Update task",
    create_calendar_item: "Create calendar item",
    update_calendar_item: "Update calendar item",
    create_plan: "Create project",
    update_plan: "Update project",
    create_note: "Create note",
    update_note: "Update note",
    create_folder: "Create folder",
    update_session: "Update session",
  };
  return `${actions[mutation.kind]}: ${proposalMutationTitle(mutation)}`;
}

export function proposalMutationTopicKey(
  mutation: ProposedWorkspaceMutation,
  identityByMutationId: Map<string, string>,
) {
  if (mutation.kind === "add_contact_tag") {
    return `relationship-tag:${normalizeProposalIdentity(mutation.contactTag.contactId)}:${normalizeProposalIdentity(mutation.contactTag.tagId)}`;
  }

  const objectId =
    mutation.kind === "update_contact" ? mutation.contactId
    : mutation.kind === "update_affiliation" ? mutation.affiliationId
    : mutation.kind === "update_opportunity" ? mutation.opportunityId
    : mutation.kind === "update_task" ? mutation.taskId
    : mutation.kind === "update_calendar_item" ? mutation.calendarItemId
    : mutation.kind === "update_plan" ? mutation.planId
    : mutation.kind === "update_note" ? mutation.noteId
    : mutation.kind === "update_session" ? mutation.sessionId
    : undefined;
  if (objectId) return `object:${normalizeProposalIdentity(objectId)}`;

  if (mutation.kind === "create_contact") {
    const email = mutation.contact.primaryEmailNormalized ?? mutation.contact.email;
    if (email) return `external:email:${normalizeProposalIdentity(email)}`;
  }
  if (mutation.kind === "create_task") {
    const rawParent =
      mutation.task.projectId ??
      mutation.task.opportunityId ??
      mutation.task.contactId ??
      "unassigned";
    const dependencyId = rawParent.startsWith("mutation:")
      ? rawParent.slice("mutation:".length)
      : "";
    const parent = dependencyId
      ? identityByMutationId.get(dependencyId) ?? rawParent
      : rawParent;
    return `parent:${normalizeProposalIdentity(parent)}:action:${normalizeProposalIdentity(mutation.task.title)}`;
  }
  if (mutation.kind === "create_affiliation") {
    return `people:${normalizeProposalIdentity(mutation.affiliation.personId)}:organization:${normalizeProposalIdentity(mutation.affiliation.organizationId)}:role:${normalizeProposalIdentity(mutation.affiliation.title ?? "")}`;
  }
  if (mutation.kind === "create_calendar_item") {
    // One event, one suggestion: a later update of the same invite merges into this topic.
    if (mutation.calendarItem.icalUid) {
      return `ical:${normalizeProposalIdentity(mutation.calendarItem.icalUid)}`;
    }
    if (mutation.calendarItem.externalEventId) {
      return `external:calendar:${normalizeProposalIdentity(mutation.calendarItem.externalEventId)}`;
    }
    return `alias:${normalizeProposalIdentity(`${mutation.calendarItem.title}:${mutation.calendarItem.startsAt}`)}`;
  }
  return `alias:${normalizeProposalIdentity(proposalMutationTitle(mutation))}`;
}

/**
 * Builds candidates in mutation order, threading the identity map so
 * `mutation:` parent references in later Tasks resolve to earlier candidates.
 * Build over the FULL mutation set before any filtering: topic keys of
 * surviving candidates must not change when a sibling is filtered out.
 */
export function buildProposalCandidates(
  mutations: ProposedWorkspaceMutation[],
): ProposalCandidate[] {
  const identityByMutationId = new Map<string, string>();
  return mutations.map((mutation) => {
    const topicKey = proposalMutationTopicKey(mutation, identityByMutationId);
    identityByMutationId.set(mutation.id, `${mutation.kind}:${topicKey}`);
    return {
      mutation,
      topicKey,
      legacyIdentityKey: `${mutation.kind}:${topicKey}`,
      dependencyMutationIds: [...(mutation.dependsOnMutationIds ?? [])],
    };
  });
}

function reassignProposalMutation(
  mutation: ProposedWorkspaceMutation,
  proposalId: string,
  existingMutationId: string | undefined,
  setDedupeKey: boolean,
): ProposedWorkspaceMutation {
  const reassigned = {
    ...mutation,
    id: existingMutationId ?? mutation.id,
    proposalBatchId: proposalId,
    sequenceNo: 1,
    ...(setDedupeKey
      ? { dedupeKey: mutation.dedupeKey ?? `canonical-manager:${proposalId}:${existingMutationId ?? mutation.id}` }
      : {}),
    dependsOnMutationIds: [],
  };
  if (reassigned.kind === "create_task") {
    return {
      ...reassigned,
      task: { ...reassigned.task, sourceProposalBatchId: proposalId },
    };
  }
  return reassigned;
}

function preserveProposalMutationTitle(
  existing: ProposedWorkspaceMutation,
  incoming: ProposedWorkspaceMutation,
): ProposedWorkspaceMutation {
  const title = proposalMutationTitle(existing);
  switch (incoming.kind) {
    case "add_contact_tag": return { ...incoming, contactTag: { ...incoming.contactTag, tagLabel: title } };
    case "create_contact": return { ...incoming, contact: { ...incoming.contact, label: title } };
    case "update_contact": return { ...incoming, patch: { ...incoming.patch, label: title } };
    case "create_affiliation": return { ...incoming, affiliation: { ...incoming.affiliation, title } };
    case "update_affiliation": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_opportunity": return { ...incoming, opportunity: { ...incoming.opportunity, title } };
    case "update_opportunity": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_task": return { ...incoming, task: { ...incoming.task, title } };
    case "update_task": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_calendar_item": return { ...incoming, calendarItem: { ...incoming.calendarItem, title } };
    case "update_calendar_item": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_plan": return { ...incoming, plan: { ...incoming.plan, title } };
    case "update_plan": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_note": return { ...incoming, title };
    case "update_note": return { ...incoming, patch: { ...incoming.patch, title } };
    case "create_folder": return { ...incoming, path: title };
    case "update_session": return { ...incoming, title };
  }
}

async function upsertProposalSource(
  userId: string,
  proposalId: string,
  source: ProposalSourceDescriptor,
  isUpdate: boolean,
  db: SupabaseLike,
) {
  const existing = await checkedMaybe<{ id: string }>(
    db
      .from("workspace_proposal_sources")
      .select("id")
      .eq("user_id", userId)
      .eq("proposal_batch_id", proposalId)
      .eq("source_type", source.sourceType)
      .eq("source_key", source.sourceKey)
      .maybeSingle(),
  );
  const sourceLinkId = existing?.id ?? randomUUID();
  await checked(
    db.from("workspace_proposal_sources").upsert(
      {
        id: sourceLinkId,
        user_id: userId,
        proposal_batch_id: proposalId,
        email_message_id: source.emailMessageId ?? null,
        source_type: source.sourceType,
        source_key: source.sourceKey,
        source_id: source.sourceId,
        source_label: source.label,
        conversation_key: source.conversationKey ?? null,
        sender_identity: source.senderIdentity ?? null,
        relation: isUpdate ? "update" : "source",
      },
      { onConflict: "user_id,proposal_batch_id,source_type,source_key" },
    ),
  );
  return sourceLinkId;
}

/**
 * Admits candidates as canonical Proposals: reserves the observation, upserts
 * the canonical batch row (preserving user-edited fields across revisions),
 * links the source, persists the pending mutation, records field evidence,
 * wires Proposal-to-Proposal dependencies, and binds suggestion references.
 *
 * Callers own what happens around admission (suppression pre-filtering,
 * organization enrichment, follow-up persistence hooks).
 */
export async function admitProposalCandidates(
  userId: string,
  candidates: ProposalCandidate[],
  source: ProposalSourceDescriptor,
  options: {
    /** Extra batch columns (summary, reason, confidence, conversation fields...). */
    batchFields: (
      mutation: ProposedWorkspaceMutation,
      existing: ExistingProposalRow | undefined,
    ) => Record<string, unknown>;
    /** Field-evidence rows for each admitted mutation. */
    evidenceRows: (
      mutation: ProposedWorkspaceMutation,
    ) => Array<{
      fieldPath: string;
      excerpt: string;
      value?: string | null;
      confidence?: number | null;
    }>;
    /** Set the manager-style dedupeKey on reassigned mutations. */
    setDedupeKey?: boolean;
    /** Runs after each mutation is persisted (e.g. suggestion assessments). */
    afterStored?: (admission: AdmittedProposal) => Promise<void>;
    /** Runs for each newly created Proposal (e.g. possible-duplicate matching). */
    onCreated?: (admission: AdmittedProposal) => Promise<void>;
  },
  db: SupabaseLike,
): Promise<AdmittedProposal[]> {
  const now = new Date().toISOString();
  const admissions: AdmittedProposal[] = [];
  const proposalIdByMutationId = new Map<string, string>();
  const reservedMutationIds: Record<string, string> = {};

  for (const candidate of candidates) {
    const canonicalIdentityKey = suggestionObservationKey(source.observationScope, candidate.mutation);
    await reserveSuggestionObservation(userId, canonicalIdentityKey, source.sourceType, source.sourceId, proposalMutationActionTitle(candidate.mutation), candidate.mutation, db);
    const existing = await checkedMaybe<ExistingProposalRow>(
      db
        .from("workspace_proposal_batches")
        .select("*")
        .eq("user_id", userId)
        .eq("canonical_identity_key", canonicalIdentityKey)
        .in("status", ["pending", "partially_approved"])
        .maybeSingle(),
    );
    const currentMutation = existing
      ? await checkedMaybe<{
          id: string;
          payload: ProposedWorkspaceMutation;
          user_edited_fields?: string[] | null;
        }>(
          db
            .from("pending_workspace_mutations")
            .select("*")
            .eq("user_id", userId)
            .eq("proposal_batch_id", existing.id)
            .maybeSingle(),
        )
      : undefined;
    const proposalId = existing?.id ?? randomUUID();
    const editedFields = Array.from(new Set([
      ...(existing?.user_edited_fields ?? []),
      ...(currentMutation?.user_edited_fields ?? []),
    ]));
    let mutation = reassignProposalMutation(candidate.mutation, proposalId, currentMutation?.id, options.setDedupeKey === true);
    if (currentMutation && editedFields.includes("title")) {
      mutation = preserveProposalMutationTitle(currentMutation.payload, mutation);
    }
    if (currentMutation) mutation = preserveSuggestionEdits(currentMutation.payload, mutation, editedFields);
    const title = proposalMutationActionTitle(mutation);
    const batchInput = {
      title: existing && editedFields.includes("title") ? existing.title : title,
      status: "pending",
      primary_item_kind: mutation.kind,
      topic_key: candidate.topicKey,
      canonical_identity_key: canonicalIdentityKey,
      canonicalized_at: existing?.canonicalized_at ?? now,
      proposal_revision: (existing?.proposal_revision ?? 0) + 1,
      updated_at: now,
      resolved_at: null,
      ...options.batchFields(mutation, existing ?? undefined),
    };

    if (existing) {
      await checked(
        db
          .from("workspace_proposal_batches")
          .update(batchInput)
          .eq("user_id", userId)
          .eq("id", proposalId),
      );
    } else {
      await checked(
        db.from("workspace_proposal_batches").insert({
          id: proposalId,
          user_id: userId,
          source_type: source.sourceType,
          source_id: source.sourceId,
          dedupe_key: `canonical:${canonicalIdentityKey}:${proposalId}`,
          ...(source.insertFields ?? {}),
          ...batchInput,
        }),
      );
    }

    const sourceLinkId = await upsertProposalSource(userId, proposalId, source, Boolean(existing), db);
    if (!await storeSuggestionObservationMutations(userId, [mutation], db)) await storePendingMutations(userId, [mutation], db);
    reservedMutationIds[candidate.mutation.id] = mutation.id;

    const admission: AdmittedProposal = {
      original: candidate.mutation,
      mutation,
      proposalId,
      title,
      created: !existing,
    };
    await options.afterStored?.(admission);

    const evidenceRows = options.evidenceRows(mutation);
    if (evidenceRows.length > 0) {
      await checked(
        db.from("workspace_proposal_field_evidence").upsert(
          evidenceRows.map((row) => ({
            user_id: userId,
            proposal_batch_id: proposalId,
            mutation_id: mutation.id,
            source_link_id: sourceLinkId,
            field_path: row.fieldPath,
            evidence_excerpt: row.excerpt,
            evidence_value: row.value ?? null,
            confidence: row.confidence ?? null,
          })),
          { onConflict: "user_id,proposal_batch_id,source_link_id,field_path,evidence_excerpt" },
        ),
      );
    }

    proposalIdByMutationId.set(candidate.mutation.id, proposalId);
    admissions.push(admission);
  }

  for (const admission of admissions) {
    for (const dependencyMutationId of admission.original.dependsOnMutationIds ?? []) {
      const dependencyProposalId = proposalIdByMutationId.get(dependencyMutationId);
      if (!dependencyProposalId || dependencyProposalId === admission.proposalId) continue;
      await checked(
        db.from("workspace_proposal_dependencies").upsert(
          {
            user_id: userId,
            proposal_batch_id: admission.proposalId,
            depends_on_proposal_batch_id: dependencyProposalId,
            relation: "requires",
          },
          { onConflict: "user_id,proposal_batch_id,depends_on_proposal_batch_id,relation" },
        ),
      );
    }
    if (admission.created) await options.onCreated?.(admission);
  }

  await bindSuggestionReferences(userId, reservedMutationIds, db);
  return admissions;
}

async function checked(
  result: PromiseLike<{ error: { message: string } | null }>,
) {
  const { error } = await result;
  if (error) throw new Error(error.message);
}

async function checkedMaybe<T>(
  result: PromiseLike<{ data: T | null; error: { message: string } | null }>,
) {
  const { data, error } = await result;
  if (error) throw new Error(error.message);
  return data;
}
