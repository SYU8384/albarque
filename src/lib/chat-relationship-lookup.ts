import type { WorkspaceContact } from "./types";
import { redactSensitiveTokens } from "./secret-redaction";

const fold = (text: string) => text.normalize("NFKC").toLocaleLowerCase();
const MAX_MATCHES = 8;

function nameFields(contact: WorkspaceContact) {
  return [contact.label, ...Object.values(contact.localizedLabels ?? {}), contact.email, ...(contact.identities ?? []).map(identity => identity.value)]
    .filter((value): value is string => typeof value === "string" && !!value.trim());
}

/**
 * Saved Relationship cards (people and organizations) that match Alba's query,
 * with each person's roles and each organization's current members.
 * A name match ranks above a match in notes or roles. Archived cards are left out.
 */
export function matchRelationships(query: string, contacts: readonly WorkspaceContact[]) {
  const phrase = fold(query.trim());
  const words = phrase.split(/[\s,.;:!?、。，]+/u).filter(word => word.length >= 2 || /[^\x00-\x7f]/.test(word));
  if (!phrase) return { matches: [], total: 0 };
  const live = contacts.filter(contact => contact.status !== "archived");
  const byId = new Map(live.map(contact => [contact.id, contact]));
  const roles = (contact: WorkspaceContact) => (contact.affiliations ?? []).flatMap(affiliation => {
    const organization = byId.get(affiliation.organizationId);
    return organization ? [{ organization: organization.label, title: affiliation.title, department: affiliation.department, status: affiliation.status }] : [];
  });
  // Search also matches an organization's names in other languages; display keeps the primary label.
  const organizationNames = (contact: WorkspaceContact) => (contact.affiliations ?? [])
    .flatMap(affiliation => Object.values(byId.get(affiliation.organizationId)?.localizedLabels ?? {}));
  // A saved primary organization link counts as current membership when no explicit affiliation says otherwise.
  const members = (organization: WorkspaceContact) => live.filter(person => {
    if (person.entityType === "organization") return false;
    const explicit = (person.affiliations ?? []).filter(affiliation => affiliation.organizationId === organization.id);
    return explicit.length ? explicit.some(affiliation => affiliation.status === "current") : person.organizationContactId === organization.id;
  });
  const scored = live.flatMap(contact => {
    const names = fold(nameFields(contact).join("\n"));
    const roleText = [...roles(contact).map(role => [role.organization, role.title, role.department].join(" ")), ...organizationNames(contact)].join("\n");
    const other = fold([contact.organization, contact.relationshipToUser, contact.relationshipSummary, contact.notes, roleText].filter(Boolean).join("\n"));
    const score = names.includes(phrase) ? 3
      : words.length && words.every(word => names.includes(word) || other.includes(word)) ? 2
      : words.some(word => names.includes(word)) ? 1 : 0;
    return score ? [{ contact, score }] : [];
  });
  scored.sort((a, b) => b.score - a.score || Date.parse(b.contact.updatedAt) - Date.parse(a.contact.updatedAt));
  const matches = scored.slice(0, MAX_MATCHES).map(({ contact }) => {
    const organization = contact.entityType === "organization";
    return {
      id: contact.id,
      name: contact.label,
      type: organization ? "organization" : "person",
      kind: contact.kind,
      status: contact.status,
      relationshipToUser: contact.relationshipToUser ?? undefined,
      organization: contact.organization || undefined,
      email: contact.email || undefined,
      relationshipSummary: contact.relationshipSummary ? redactSensitiveTokens(contact.relationshipSummary).slice(0, 1500) : undefined,
      notes: contact.notes ? redactSensitiveTokens(contact.notes).slice(0, 3000) : undefined,
      roles: organization ? undefined : roles(contact),
      members: organization ? members(contact).slice(0, 20).map(person => person.label) : undefined,
      lastInteractionAt: contact.lastInteractionAt,
      nextFollowUpAt: contact.nextFollowUpAt,
    };
  });
  return { matches, total: scored.length };
}
