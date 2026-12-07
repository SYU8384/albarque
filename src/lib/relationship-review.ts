import {normalizeLocalizedLabels} from "./contact-names";
import type { ProposedWorkspaceMutation, ReviewPacketSummary, WorkspaceContact } from "./types";

export type RelationshipReview = {
  rootId: string;
  packets: ReviewPacketSummary[];
  contacts: WorkspaceContact[];
  contactReferences?: Record<string,string>;
  mutationRedirects?: Record<string,string>;
  blockedReason?: string;
};
export type RelationshipReviewInput = {
  packets: Array<{ id: string; updatedAt: string; selectedMutationIds: string[]; requiredProposalIds: string[] }>;
  edits: Record<string, Record<string, string>>;
};

/** Only descriptive fields are editable; identities and dependency links stay server-owned. */
export function editRelationshipMutation(mutation: ProposedWorkspaceMutation, fields: Record<string, string>) {
  const contact = mutation.kind === "create_contact";
  if (!contact && mutation.kind !== "create_affiliation") throw new Error("Review this change separately.");
  const allowed = contact ? ["label", "email", "relationshipSummary"] : ["title", "department", "status"];
  if (Object.keys(fields).some(key => (!allowed.includes(key) && !(contact && /^localizedLabels\.[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(key))) || typeof fields[key] !== "string" || fields[key].length > 2000)) throw new Error("Invalid relationship fields.");
  if (contact) {
    if (fields.label !== undefined && (!fields.label.trim() || fields.label.length>240)) throw new Error("A name is required.");
    if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) throw new Error("Enter a valid email address.");
    const localizedLabels = {...mutation.contact.localizedLabels};
    const descriptive = Object.fromEntries(Object.entries(fields).filter(([key])=>!key.startsWith("localizedLabels.")));
    for(const [key,value] of Object.entries(fields))if(key.startsWith("localizedLabels.")){
      if(value.length>240)throw new Error("Names must be at most 240 characters.");
      localizedLabels[key.slice(16)]=value;
    }
    return { ...mutation, contact: { ...mutation.contact, ...descriptive, localizedLabels:normalizeLocalizedLabels(localizedLabels) } } as ProposedWorkspaceMutation;
  }
  if (fields.status && !["current", "former"].includes(fields.status)) throw new Error("Choose current or former.");
  return { ...mutation, affiliation: { ...mutation.affiliation, ...fields } } as ProposedWorkspaceMutation;
}
