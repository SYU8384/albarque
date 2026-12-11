import { randomUUID } from "node:crypto";
import type { ProposedWorkspaceMutation } from "@/lib/types";
import { addressOf, comparableName, nameFromAddress, suggestPeopleFromMail, type PersonSuggestion, type SuggestionMailRow } from "@/lib/relationship-people-suggestions";
import { createSupabaseAdmin } from "./supabase-admin";
import { applyWorkspaceMutationsDirectly, undoWorkspaceMutationAuditEvent } from "./workspace-mutation-store";
import { listRelationships } from "./workspace-domain-store";

type Db = ReturnType<typeof createSupabaseAdmin>;

/** How far back mail is read, and how much of it. */
const LOOKBACK_DAYS = 365;
const MAX_ROWS = 6000;
const PAGE = 1000;
const MAIL_FIELDS = "direction,sender,recipients,cc,bcc,received_at,normalized_from_email,list_id,list_unsubscribe,bulk_indicators,gmail_labels,verification_matched,triage_flags,triage_queue";

async function rows<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

async function recentMail(userId: string, db: Db) {
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const mail: SuggestionMailRow[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
    const page = await rows<SuggestionMailRow>(db.from("email_messages").select(MAIL_FIELDS)
      .eq("user_id", userId).gte("received_at", since)
      .order("received_at", { ascending: false }).range(offset, offset + PAGE - 1));
    mail.push(...page);
    if (page.length < PAGE) break;
  }
  return mail;
}

async function ownAddresses(userId: string, mail: SuggestionMailRow[], db: Db) {
  const [accounts, connectors] = await Promise.all([
    rows<{ email: string | null }>(db.from("email_accounts").select("email").eq("user_id", userId)),
    // The hosted-era connector table may hold a Gmail address too; read it if it is there.
    rows<{ from_email: string | null }>(db.from("email_connectors").select("from_email").eq("user_id", userId)).catch(() => []),
  ]);
  return new Set([
    ...accounts.map(row => addressOf(row.email)),
    ...connectors.map(row => addressOf(row.from_email)),
    // Whatever address the owner sends from is theirs, aliases included.
    ...mail.filter(row => row.direction === "outgoing").map(row => addressOf(row.sender)),
  ].filter(Boolean));
}

async function knownAddresses(userId: string, db: Db) {
  const [contacts, identities] = await Promise.all([
    rows<{ email: string | null; primary_email_normalized: string | null }>(db.from("workspace_contacts").select("email,primary_email_normalized").eq("user_id", userId)),
    rows<{ identity_value: string }>(db.from("workspace_contact_identities").select("identity_value").eq("user_id", userId).eq("identity_type", "email")),
  ]);
  return [...contacts.flatMap(row => [row.email, row.primary_email_normalized]), ...identities.map(row => row.identity_value)]
    .map(addressOf).filter(Boolean);
}

async function dismissedAddresses(userId: string, db: Db) {
  return (await rows<{ email_normalized: string }>(db.from("relationship_suggestion_dismissals").select("email_normalized").eq("user_id", userId)))
    .map(row => row.email_normalized);
}

export async function listPeopleSuggestions(userId: string, db: Db = createSupabaseAdmin()): Promise<PersonSuggestion[]> {
  const mail = await recentMail(userId, db);
  const [ownEmails, knownEmails, dismissedEmails] = await Promise.all([ownAddresses(userId, mail, db), knownAddresses(userId, db), dismissedAddresses(userId, db)]);
  return suggestPeopleFromMail(mail, { ownEmails, knownEmails, dismissedEmails });
}

export type PeopleSuggestionChoice = { email: string; name?: string };
/** A ticked person whose name matches a saved person with no address: the owner decides, not this batch. */
export type PeopleSuggestionNameMatch = { email: string; name: string; contactId: string; contactLabel: string };

type SavedContactRow = { id: string; label: string; email: string | null; localized_labels: Record<string, string> | null };

/** Save the people the owner ticked as Relationships, in one step the owner can undo. */
export async function addSuggestedPeople(userId: string, choices: PeopleSuggestionChoice[], db: Db = createSupabaseAdmin()) {
  const known = new Set(await knownAddresses(userId, db));
  const saved = await rows<SavedContactRow>(db.from("workspace_contacts").select("id,label,email,localized_labels").eq("user_id", userId));
  // Saving a new card under the name of a saved person who has no address is refused by the
  // transaction (it may be the same person), so those are handed back for the owner to decide.
  const savedByName = new Map<string, SavedContactRow>();
  for (const contact of saved) {
    if (contact.email) continue;
    for (const name of [contact.label, ...Object.values(contact.localized_labels ?? {})]) {
      const key = comparableName(name);
      if (key && !savedByName.has(key)) savedByName.set(key, contact);
    }
  }
  const people = new Map<string, string>();
  const nameMatches: PeopleSuggestionNameMatch[] = [];
  for (const choice of choices) {
    const email = addressOf(choice.email);
    if (!email || known.has(email) || people.has(email)) continue;
    const name = (choice.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || nameFromAddress(email);
    const match = savedByName.get(comparableName(name));
    if (match) { nameMatches.push({ email, name, contactId: match.id, contactLabel: match.label }); continue; }
    people.set(email, name);
  }
  let undoToken: string | undefined;
  if (people.size) {
    const mutations: ProposedWorkspaceMutation[] = [...people].map(([email, label]) => ({
      id: randomUUID(),
      kind: "create_contact",
      contact: { label, email, primaryEmailNormalized: email, kind: "other", status: "active", entityType: "person", notes: "" },
    }));
    undoToken = (await applyWorkspaceMutationsDirectly(userId, mutations, db, { audit: { sourceType: "manual", commandText: "Add people you write to" } })).undoToken;
  }
  const relationships = people.size ? await listRelationships(userId) : [];
  return {
    added: people.size,
    contacts: relationships.filter(contact => people.has(addressOf(contact.email))),
    nameMatches,
    undoToken,
  };
}

/**
 * Take back one Add: the people it saved are removed again and return to the suggestions.
 * Refused once any of them was edited, tagged or linked to an organization after the add,
 * so Undo never throws away work the owner did on those cards since.
 */
export async function undoAddedPeople(userId: string, undoToken: string, db: Db = createSupabaseAdmin()) {
  const events = await rows<{ applied_refs: Array<{ objectType?: string; objectId?: string }> | null; undone_at: string | null }>(
    db.from("workspace_mutation_audit_events").select("applied_refs,undone_at").eq("user_id", userId).eq("id", undoToken).limit(1)
  );
  const event = events[0];
  if (!event) throw new Error("This add can no longer be undone.");
  if (event.undone_at) return { undone: false as const, reason: "already_undone" as const };
  const ids = (event.applied_refs ?? []).filter(ref => ref.objectType === "relationship" && ref.objectId).map(ref => ref.objectId as string);
  if (ids.length) {
    const [contacts, tags, affiliations] = await Promise.all([
      rows<{ created_at: string; updated_at: string }>(db.from("workspace_contacts").select("created_at,updated_at").eq("user_id", userId).in("id", ids)),
      rows<{ id: string }>(db.from("workspace_contact_tag_memberships").select("id").eq("user_id", userId).in("contact_id", ids).limit(1)),
      rows<{ id: string }>(db.from("workspace_relationship_affiliations").select("id").eq("user_id", userId).in("person_id", ids).limit(1)),
    ]);
    const edited = contacts.some(contact => new Date(contact.updated_at).getTime() > new Date(contact.created_at).getTime());
    if (edited || tags.length || affiliations.length) return { undone: false as const, reason: "changed" as const };
  }
  return undoWorkspaceMutationAuditEvent(userId, undoToken, db);
}

/** "Not a relationship": never suggest these addresses again. */
export async function dismissSuggestedPeople(userId: string, emails: string[], db: Db = createSupabaseAdmin()) {
  const values = [...new Set(emails.map(addressOf).filter(Boolean))];
  if (!values.length) return { dismissed: 0 };
  const { error } = await db.from("relationship_suggestion_dismissals")
    .upsert(values.map(email => ({ user_id: userId, email_normalized: email })), { onConflict: "user_id,email_normalized", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
  return { dismissed: values.length };
}
