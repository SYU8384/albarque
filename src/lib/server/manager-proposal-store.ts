import {canonicalSuggestionId} from "./suggestion-identity";
import { enrichOrganizationProposals } from "./organization-proposals";
import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GeneratedRow } from "@/lib/supabase/row";
import { normalizeProposalIdentity } from "@/lib/proposal-integration";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";
import {
  admitProposalCandidates,
  buildProposalCandidates,
  proposalMutationTitle,
} from "./proposal-pipeline";
import {
  reserveSuggestionObservation,
  suggestionObservationKey,
} from "./suggestion-admission";

type SupabaseLike = Pick<SupabaseClient, "from">;

type KnowledgeDraft = Pick<GeneratedRow<"canonical_memory_entries">,
  "id" | "section" | "body_md" | "normalized_key" | "topic_key" | "topic_title" |
  "reason" | "confidence" | "status" | "revision" | "proposal_batch_id"
>;
type KnowledgeProposal = Pick<GeneratedRow<"workspace_proposal_batches">,
  "id" | "status" | "title" | "user_edited_fields" | "proposal_revision" |
  "canonicalized_at" | "canonical_identity_key"
>;
const openProposalStatuses = ["pending", "partially_approved"];

/** Compatibility wrapper: Manager candidates are the shared pipeline candidates. */
export function buildManagerProposalCandidates(
  mutations: ProposedWorkspaceMutation[],
) {
  return buildProposalCandidates(mutations).map((candidate) => ({
    mutation: candidate.mutation,
    topicKey: candidate.topicKey,
    canonicalIdentityKey: candidate.legacyIdentityKey,
    dependencyMutationIds: candidate.dependencyMutationIds,
  }));
}

export async function createManagerProposalPacket(
  userId: string,
  input: {
    sourceId?: string;
    emailMessageId?: string;
    userMessage: string;
    reply: string;
    mutations: ProposedWorkspaceMutation[];
    memoryEntryIds: string[];
  },
  db: SupabaseLike = createSupabaseAdmin(),
) {
  if (input.mutations.length === 0 && input.memoryEntryIds.length === 0)
    return undefined;

  const sourceId = input.sourceId ?? randomUUID();
  const sourceKey = `chat:${sourceId}`;
  const now = new Date().toISOString();
  const summary =
    input.reply.trim().slice(0, 1000) ||
    "Manager proposal awaiting your review.";
  const reason = "The Manager proposed this durable change after your request.";
  const proposalIds: string[] = [];

  if (input.mutations.length > 0) {
    const admissions = await admitProposalCandidates(
      userId,
      buildProposalCandidates(input.mutations),
      {
        sourceType: "chat",
        sourceId,
        observationScope: sourceKey,
        sourceKey,
        label: input.userMessage.trim().slice(0, 160) || "Manager conversation",
        conversationKey: sourceId,
        senderIdentity: "manager",
        emailMessageId: input.emailMessageId ?? null,
      },
      {
        setDedupeKey: true,
        batchFields: (mutation) => ({
          summary,
          reason: mutation.reason?.trim() || reason,
          confidence: mutation.confidence ?? null,
        }),
        evidenceRows: (mutation) => [
          {
            fieldPath: "title",
            excerpt:
              input.userMessage.trim() ||
              "Manager response proposed this durable change.",
            value: proposalMutationTitle(mutation),
            confidence: mutation.confidence ?? null,
          },
        ],
      },
      db,
    );
    proposalIds.push(...admissions.map((admission) => admission.proposalId));
  }

  if (input.memoryEntryIds.length > 0) {
    const memoryEntries = await checkedArray<KnowledgeDraft>(
      db
        .from("canonical_memory_entries")
        .select("*")
        .eq("user_id", userId)
        .eq("status", "suggested")
        .in("id", input.memoryEntryIds),
    );

    for (const entry of memoryEntries) {
      const observationKey = suggestionObservationKey(sourceKey, {
        kind: "knowledge", section: entry.section, body: entry.body_md,
      });
      const findProposal = () => {
        const query = db.from("workspace_proposal_batches").select("*")
          .eq("user_id", userId).eq("source_type", "chat").eq("primary_item_kind", "knowledge");
        return checkedMaybe<KnowledgeProposal>(entry.proposal_batch_id
          ? query.eq("id", entry.proposal_batch_id).maybeSingle()
          : query.eq("canonical_identity_key", observationKey)
            .order("created_at", { ascending: false }).limit(1).maybeSingle());
      };

      // Look for the original decision before reserving a new pending proposal.
      let existing = await findProposal();
      if (!existing && entry.proposal_batch_id) continue;
      if (!existing) {
        await reserveSuggestionObservation(userId, observationKey, "chat", sourceId, entry.topic_title || "Knowledge", null, db);
        existing = await findProposal();
      }

      let draft = entry;
      if (existing && !entry.proposal_batch_id) {
        const savedDraft = await checkedMaybe<KnowledgeDraft>(
          db.from("canonical_memory_entries").select("*")
            .eq("user_id", userId).eq("proposal_batch_id", existing.id)
            .order("created_at", { ascending: true }).limit(1).maybeSingle(),
        );
        if (savedDraft || !openProposalStatuses.includes(existing.status)) {
          // The retry captured another memory row for the same turn. Keep the
          // original draft or decision and retire only the unlinked retry.
          await checked(
            db.from("canonical_memory_entries")
              .update({ status: "archived", revision: entry.revision + 1, updated_at: now })
              .eq("user_id", userId).eq("id", entry.id).eq("status", "suggested")
              .eq("revision", entry.revision).is("proposal_batch_id", null),
          );
          if (!savedDraft || savedDraft.status !== "suggested") continue;
          draft = savedDraft;
        }
      }
      if (existing && !openProposalStatuses.includes(existing.status)) continue;

      const topicKey = `knowledge:${normalizeProposalIdentity(
        draft.topic_key || `${draft.section}:${draft.normalized_key}`,
      )}`;
      const canonicalIdentityKey = existing?.canonical_identity_key ?? observationKey;
      const proposalId = existing?.id ?? randomUUID();
      const title =
        draft.topic_title?.trim() ||
        `Knowledge: ${draft.body_md.trim().slice(0, 100)}`;
      const batchInput = {
        title: existing?.user_edited_fields?.includes("title") ? existing.title : title,
        summary: draft.body_md,
        reason:
          draft.reason?.trim() ||
          "The Manager suggests saving this knowledge after your review.",
        confidence:
          draft.confidence === "high"
            ? 0.9
            : draft.confidence === "low"
              ? 0.5
              : 0.7,
        status: existing?.status ?? "pending",
        primary_item_kind: "knowledge",
        topic_key: topicKey,
        canonical_identity_key: canonicalIdentityKey,
        canonicalized_at: existing?.canonicalized_at ?? now,
        proposal_revision: (existing?.proposal_revision ?? 0) + 1,
        updated_at: now,
        resolved_at: null,
      };
      if (existing) {
        const updated = await checkedMaybe<{ id: string }>(
          db.from("workspace_proposal_batches")
            .update(batchInput)
            .eq("user_id", userId).eq("id", proposalId)
            .eq("status", existing.status).eq("proposal_revision", existing.proposal_revision)
            .select("id").maybeSingle(),
        );
        if (!updated) continue;
      } else {
        await checked(
          db.from("workspace_proposal_batches").insert({
            id: proposalId,
            user_id: userId,
            source_type: "chat",
            source_id: sourceId,
            dedupe_key: `canonical:${canonicalIdentityKey}:${proposalId}`,
            ...batchInput,
          }),
        );
      }
      const sourceLinkId = await upsertManagerSource(
        userId,
        proposalId,
        sourceId,
        sourceKey,
        input.userMessage,
        Boolean(existing),
        db,
      );
      if (!draft.proposal_batch_id) {
        await checked(
          db.from("workspace_proposal_field_evidence").upsert(
            {
              user_id: userId,
              proposal_batch_id: proposalId,
              mutation_id: null,
              source_link_id: sourceLinkId,
              field_path: "bodyMd",
              evidence_excerpt:
                input.userMessage.trim() ||
                "Manager response proposed this knowledge.",
              evidence_value: draft.body_md,
              confidence: batchInput.confidence,
            },
            {
              onConflict:
                "user_id,proposal_batch_id,source_link_id,field_path,evidence_excerpt",
            },
          ),
        );
        const attached = await checkedMaybe<{ id: string }>(
          db.from("canonical_memory_entries")
            .update({ proposal_batch_id: proposalId, updated_at: now })
            .eq("user_id", userId).eq("id", draft.id).eq("status", "suggested")
            .eq("revision", draft.revision).is("proposal_batch_id", null)
            .select("id").maybeSingle(),
        );
        if (!attached) continue;
      }
      proposalIds.push(proposalId);
    }
  }

  await enrichOrganizationProposals(userId, db);
  return proposalIds[0] ? canonicalSuggestionId(userId, proposalIds[0], db) : undefined;
}

async function upsertManagerSource(
  userId: string,
  proposalId: string,
  sourceId: string,
  sourceKey: string,
  userMessage: string,
  isUpdate: boolean,
  db: SupabaseLike,
) {
  const existing = await checkedMaybe<{ id: string }>(
    db
      .from("workspace_proposal_sources")
      .select("id")
      .eq("user_id", userId)
      .eq("proposal_batch_id", proposalId)
      .eq("source_type", "chat")
      .eq("source_key", sourceKey)
      .maybeSingle(),
  );
  const sourceLinkId = existing?.id ?? randomUUID();
  await checked(
    db.from("workspace_proposal_sources").upsert(
      {
        id: sourceLinkId,
        user_id: userId,
        proposal_batch_id: proposalId,
        email_message_id: null,
        source_type: "chat",
        source_key: sourceKey,
        source_id: sourceId,
        source_label: userMessage.trim().slice(0, 160) || "Manager conversation",
        conversation_key: sourceId,
        sender_identity: "manager",
        relation: isUpdate ? "update" : "source",
      },
      { onConflict: "user_id,proposal_batch_id,source_type,source_key" },
    ),
  );
  return sourceLinkId;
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

async function checkedArray<T>(
  result: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const { data, error } = await result;
  if (error) throw new Error(error.message);
  return data ?? [];
}
