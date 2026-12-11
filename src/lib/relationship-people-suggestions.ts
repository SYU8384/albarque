import { automatedSenderAddress, emailSenderKind, roleSenderAddress, senderFieldsFromRow } from "./email-sender-kind";

/**
 * People the owner writes to, offered on Relationships for the owner to add.
 *
 * Works from stored mail alone, with or without AI: a person qualifies once the owner has
 * written to them, and either they wrote back or the owner wrote to them more than once.
 * Newsletters, lists, no-reply and other automated senders never qualify, nor do the owner's
 * own addresses, people already saved, or people the owner said no to.
 */
export type PersonSuggestion = {
  email: string;
  name: string;
  /** Emails the owner sent them (To or Cc). */
  sent: number;
  /** Emails they sent the owner, counting only personal mail. */
  received: number;
  lastAt: string;
};

export type SuggestionMailRow = {
  direction: string;
  sender: string;
  recipients?: string[] | null;
  cc?: string[] | null;
  bcc?: string[] | null;
  received_at: string;
  normalized_from_email?: string | null;
  list_id?: string | null;
  list_unsubscribe?: string | null;
  bulk_indicators?: string[] | null;
  gmail_labels?: string[] | null;
  verification_matched?: boolean | null;
  triage_flags?: string[] | null;
  triage_queue?: string | null;
};

/** Mail sent to more people than this is a broadcast, not correspondence. */
export const BROADCAST_RECIPIENTS = 10;
export const SUGGESTION_LIMIT = 30;

/** A name compared the way saved-record matching compares it: case, width, titles and punctuation aside. */
export function comparableName(value: string | undefined | null) {
  return (value ?? "").normalize("NFKC").toLowerCase()
    .replace(/(^|\s)(professor|prof\.?|dr\.?|mr\.?|mrs\.?|ms\.?)(?=\s|$)/gu, " ")
    .replace(/[^\p{L}\p{N}@._-]+/gu, " ").trim();
}

// The local part may hold an apostrophe (o'connor@…); a quote around a bare address is trimmed.
const ADDRESS = /[^\s<>",;:()]+@[^\s<>"',;:()]+\.[^\s<>"',;:()]+/;

/** Longer than any real "Name <address>" header value. */
export const MAX_ADDRESS_TEXT = 1000;

export function addressOf(value: string | undefined | null) {
  // The pattern is unanchored, so it only ever sees a header-sized string.
  const text = (value ?? "").slice(0, MAX_ADDRESS_TEXT);
  const match = ADDRESS.exec(text);
  if (!match) return "";
  let address = match[0].replace(/^mailto:/i, "");
  // Only a quote that also closes after the address wraps it ('a@b'); otherwise it is part of the local part.
  if (address.startsWith("'") && text[match.index + match[0].length] === "'") address = address.replace(/^'+/, "");
  return address.toLowerCase();
}

/** The display name in `"Name" <a@b>`, or nothing when the value is a bare address. */
export function displayNameOf(value: string | undefined | null) {
  // The name is whatever precedes the angle-bracketed address; no markup characters survive.
  const name = (value ?? "").split("<")[0].replace(/["<>]/g, "").trim().replace(/^'+|'+$/g, "").trim();
  return name && !name.includes("@") ? name.replace(/\s+/g, " ").slice(0, 120) : "";
}

/** A readable name from an address alone: "tang.wei@x" becomes "Tang Wei". */
export function nameFromAddress(email: string) {
  const local = email.split("@")[0]?.split("+")[0] ?? email;
  const words = local.split(/[._-]+/).filter(word => word && !/^\d+$/.test(word));
  if (!words.length) return email;
  return words.map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
}

export function suggestPeopleFromMail(
  rows: SuggestionMailRow[],
  options: { ownEmails: Iterable<string>; knownEmails: Iterable<string>; dismissedEmails: Iterable<string>; limit?: number },
): PersonSuggestion[] {
  const own = new Set([...options.ownEmails].map(email => email.toLowerCase()));
  const skip = new Set([...options.knownEmails, ...options.dismissedEmails].map(email => email.toLowerCase()));
  type Tally = PersonSuggestion & { nameAt: string; automated: boolean };
  const people = new Map<string, Tally>();
  const tally = (email: string) => {
    let person = people.get(email);
    if (!person) {
      person = { email, name: "", nameAt: "", sent: 0, received: 0, lastAt: "", automated: false };
      people.set(email, person);
    }
    return person;
  };
  const seen = (person: Tally, at: string, name: string) => {
    if (at > person.lastAt) person.lastAt = at;
    // The newest name wins, so a changed display name is picked up.
    if (name && at >= person.nameAt) { person.name = name; person.nameAt = at; }
  };

  for (const row of rows) {
    const at = row.received_at ?? "";
    // Mail to a crowd, either way, is a broadcast: it says nothing about knowing each person.
    const everyone = new Set([...(row.recipients ?? []), ...(row.cc ?? []), ...(row.bcc ?? [])].map(addressOf).filter(Boolean));
    if (everyone.size > BROADCAST_RECIPIENTS) continue;
    if (row.direction === "outgoing") {
      const to = [...(row.recipients ?? []), ...(row.cc ?? [])];
      const addresses = [...new Map(to.map(value => [addressOf(value), value] as const)).entries()].filter(([email]) => email && !own.has(email));
      if (!addresses.length) continue;
      for (const [email, value] of addresses) {
        const person = tally(email);
        person.sent += 1;
        seen(person, at, displayNameOf(value));
      }
      continue;
    }
    const email = addressOf(row.normalized_from_email || row.sender);
    if (!email || own.has(email)) continue;
    const person = tally(email);
    // A role address (support@) writing back is a personal reply here whatever its Inbox queue;
    // list, bulk, marketing and no-reply mail still is not.
    if (emailSenderKind(senderFieldsFromRow({ ...row, normalized_from_email: email, triage_queue: "needs_reply" })) !== "person") {
      person.automated = true;
      continue;
    }
    person.received += 1;
    seen(person, at, displayNameOf(row.sender));
  }

  return [...people.values()]
    .filter(person => !skip.has(person.email) && !own.has(person.email) && !automatedSenderAddress(person.email))
    // Mail they sent that reads as automated (a newsletter, a list) counts against them only when
    // they never wrote personally: a colleague who also sends a list digest stays a person.
    .filter(person => !(person.automated && person.received === 0))
    // A role address (support@, billing@) counts only when someone there wrote back personally.
    .filter(person => !(roleSenderAddress(person.email) && person.received === 0))
    .filter(person => person.sent > 0 && (person.received > 0 || person.sent > 1))
    .sort((a, b) => score(b) - score(a) || b.lastAt.localeCompare(a.lastAt) || a.email.localeCompare(b.email))
    .slice(0, options.limit ?? SUGGESTION_LIMIT)
    .map(({ email, name, sent, received, lastAt }) => ({ email, name: name || nameFromAddress(email), sent, received, lastAt }));
}

/** Writing to someone says more than hearing from them; both ways says most. */
function score(person: Pick<PersonSuggestion, "sent" | "received">) {
  return person.sent * 2 + person.received + (person.sent && person.received ? 3 : 0);
}
