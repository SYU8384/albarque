import { createSupabaseAdmin } from "./supabase-admin";
import { getReviewPacket, ReviewPacketValidationError, validateSelectedReviewMutations, type ReviewPacket } from "./review-store";
import { applyWorkspaceMutationBatchTransaction } from "./workspace-mutation-store";
import { editRelationshipMutation, type RelationshipReview, type RelationshipReviewInput } from "@/lib/relationship-review";
import type { WorkspaceContact } from "@/lib/types";

import {matchContactIdentity} from "@/lib/contact-reconciliation";
import {collectMutationReferences} from "@/lib/relationship-mutation-order";

type Db = ReturnType<typeof createSupabaseAdmin>;
export class RelationshipReviewChangedError extends Error {}

export async function getRelationshipReview(userId: string, id: string, db: Db = createSupabaseAdmin()): Promise<RelationshipReview> {
  const root = await getReviewPacket(userId, id, db);
  if (!["pending","partially_approved"].includes(root.status)) throw new RelationshipReviewChangedError("This review is already resolved. Reopen the suggestions list.");
  if (!root.mutations.some(m => m.kind === "create_affiliation")) throw new ReviewPacketValidationError("An affiliation review is required.");
  const packets: ReviewPacket[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  let blockedReason: string | undefined;
  async function visit(packet: ReviewPacket) {
    if (visiting.has(packet.id)) { blockedReason = "Required proposals form a cycle. Review the proposals before approving."; return; }
    if (seen.has(packet.id)) return;
    if (seen.size >= 20) throw new ReviewPacketValidationError("Review at most twenty related proposals together.");
    seen.add(packet.id); visiting.add(packet.id);
    for (const dependency of packet.proposalDependencies.filter(d => d.relation === "requires")) {
      if (dependency.status === "approved") continue;
      if (!dependency.status || ["rejected", "superseded"].includes(dependency.status)) { blockedReason = "A required proposal is unavailable. Resolve it before approving."; continue; }
      await visit(await getReviewPacket(userId, dependency.dependsOnProposalId, db));
    }
    visiting.delete(packet.id);
    if (packet.mutations.some(m => !["create_contact", "create_affiliation"].includes(m.kind)) || packet.knowledgeSuggestions.some(k => k.status === "suggested")) blockedReason = "A related proposal contains other changes. Review it separately before approving this relationship.";
    if (!packet.canApproveSelected || packet.mutations.some(m => m.contactReconciliation && !m.contactReconciliation.resolved && m.contactReconciliation.classification !== "new_person")) blockedReason = "A related person needs clarification before approval.";
    if (!["pending", "partially_approved"].includes(packet.status)) blockedReason = "This review is already resolved. Reopen the suggestions list.";
    packets.push(packet);
  }
  await visit(root);
  const rpcDb=db as typeof db & {rpc: typeof db.rpc};
  const redirectResult=rpcDb.rpc ? await rpcDb.rpc("om_suggestion_mutation_redirects",{p_user_id:userId}) : null;
  if(redirectResult?.error)throw new Error(redirectResult.error.message);
  const mutationRedirects=(redirectResult?.data && typeof redirectResult.data==="object" && !Array.isArray(redirectResult.data)) ? redirectResult.data as Record<string,string> : {};
  if(blockedReason)return {rootId:root.id,packets,contacts:[],mutationRedirects,blockedReason};
  const contactReferences: Record<string,string> = {};
  const currentIds = new Set(packets.flatMap(p=>p.mutations.map(m=>m.id)));
  for (const ref of collectMutationReferences(packets.flatMap(p=>p.mutations))) {
    if (currentIds.has(ref)) continue;
    const {data,error} = await db.from("workspace_mutation_audit_events").select("applied_refs").eq("user_id",userId).contains("mutation_ids",[ref]).is("undone_at",null);
    if(error)throw new Error(error.message);
    for(const row of data??[])for(const applied of row.applied_refs??[])if(applied.mutationId===ref&&applied.objectType==="relationship")contactReferences[ref]=applied.objectId;
    if(!contactReferences[ref])blockedReason="A required saved relationship is unavailable. Refresh the review.";
  }
  const contactIds = new Set<string>(Object.values(contactReferences));
  for (const packet of packets) for (const m of packet.mutations) {
    if (m.kind === "create_affiliation") for (const ref of [m.affiliation.personId, m.affiliation.organizationId]) {
      if (!ref.startsWith("mutation:") && !ref.startsWith("pending:")) contactIds.add(ref);
    }
  }
  const contacts: WorkspaceContact[] = [];
  if (contactIds.size) {
    const { data, error } = await db.from("workspace_contacts").select("id,label,localized_labels,entity_type,relationship_summary,organization,status,kind,notes,updated_at").eq("user_id", userId).in("id", [...contactIds]);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) contacts.push({id: row.id, label: row.label, localizedLabels: row.localized_labels, entityType: row.entity_type, relationshipSummary: row.relationship_summary, organization: row.organization, status: row.status, kind: row.kind, notes: row.notes, updatedAt: row.updated_at} as WorkspaceContact);
    if (contacts.length !== contactIds.size) blockedReason = "A saved person or organization is unavailable. Refresh the review.";
  }
  return {rootId: root.id, packets, contacts, contactReferences, mutationRedirects, blockedReason};
}

export async function approveRelationshipReview(userId: string, id: string, input: RelationshipReviewInput, db: Db = createSupabaseAdmin()) {
  if (!input || !Array.isArray(input.packets) || input.packets.length > 20 || !input.edits || typeof input.edits !== "object" || Array.isArray(input.edits)) throw new ReviewPacketValidationError("Reviewed proposals are required.");
  if(input.packets.some(p=>!p||typeof p.id!=="string"||typeof p.updatedAt!=="string"||!Array.isArray(p.selectedMutationIds)||!Array.isArray(p.requiredProposalIds)))throw new ReviewPacketValidationError("Each reviewed proposal needs its version, selection and dependencies.");
  const review = await getRelationshipReview(userId, id, db);
  if (review.blockedReason) throw new RelationshipReviewChangedError(review.blockedReason);
  const packets = review.packets as ReviewPacket[];
  if (input.packets.length !== packets.length || new Set(input.packets.map(p => p.id)).size !== packets.length) throw new RelationshipReviewChangedError("Related proposals changed. Refresh and review all changes.");
  for (const packet of packets) {
    const snapshot = input.packets.find(p => p.id === packet.id);
    if (!snapshot || snapshot.updatedAt !== packet.updatedAt || !Array.isArray(snapshot.selectedMutationIds) || snapshot.selectedMutationIds.length !== packet.mutations.length || new Set(snapshot.selectedMutationIds).size !== packet.mutations.length || packet.mutations.some(m => !snapshot.selectedMutationIds.includes(m.id))) throw new RelationshipReviewChangedError("A proposal changed. Refresh and review the changes before approving.");
    if (!Array.isArray(snapshot.requiredProposalIds) || JSON.stringify([...snapshot.requiredProposalIds].sort()) !== JSON.stringify(packet.proposalDependencies.filter(d=>d.relation==="requires").map(d=>d.dependsOnProposalId).sort())) throw new RelationshipReviewChangedError("Required proposals changed. Refresh the review.");
  }
  const original = packets.flatMap(p => p.mutations);
  validateSelectedReviewMutations(original, original.map(m=>m.id));
  if (Object.keys(input.edits).some(key => !original.some(m => m.id === key))) throw new ReviewPacketValidationError("Edit only the displayed changes.");
  let mutations;
  try { mutations = original.map(m => editRelationshipMutation(m, input.edits[m.id] ?? {})); }
  catch (e) { throw new ReviewPacketValidationError((e as Error).message); }
  const renamed = mutations.filter(m=>m.kind==="create_contact" && Object.keys(input.edits[m.id]??{}).some(k=>k==="label"||k==="email"||k.startsWith("localizedLabels.")));
  if(renamed.length){
    const {data,error}=await db.from("workspace_contacts").select("id,label,localized_labels,email,entity_type,organization").eq("user_id",userId);
    if(error)throw new Error(error.message);
    const saved=(data??[]).map(c=>({id:c.id,label:c.label,localizedLabels:c.localized_labels,email:c.email,entityType:c.entity_type,organization:c.organization})) as WorkspaceContact[];
    for(const m of renamed){
      if(m.kind!=="create_contact")continue;
      const matches=m.contact.entityType==="organization"
        ? saved.filter(c=>c.entityType==="organization"&&c.label.normalize("NFKC").trim().toLowerCase()===m.contact.label.normalize("NFKC").trim().toLowerCase())
        : matchContactIdentity(m.contact,saved.filter(c=>c.entityType!=="organization"),[]).candidates;
      if(matches.length)throw new ReviewPacketValidationError("This name or email matches an existing relationship. Resolve the identity before approving.");
    }
  }
  try {
    await applyWorkspaceMutationBatchTransaction(userId, mutations, db, {
      reviewedPackets: input.packets, reviewedMutations: original,
      pendingDeleteIds: original.map(m => m.id),
      sources: packets.flatMap(p => [{proposalBatchId: p.id}, ...p.proposalSources.filter(s => s.emailMessageId).map(s => ({proposalBatchId: p.id, emailMessageId: s.emailMessageId}))]),
      audit: {sourceType: "review", sourceId: id, commandText: "Approve relationship review"},
    });
  } catch (e) {
    if (/changed|resolved|unavailable|reviewed|dependency/i.test((e as Error).message)) throw new RelationshipReviewChangedError("The review changed. Refresh and review the changes before approving.");
    throw e;
  }
  return {approved: true};
}
