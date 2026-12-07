/**
 * Deterministic organization-name matching. Recognizes the same organization
 * written differently ("School of Urban Studies & Economics, Hollin
 * University" and "Faculty of Urban Studies and Economics (SPSE)") while
 * keeping distinct units apart: a Graduate School never matches a School or
 * Faculty, and a parent university alone never matches one of its units.
 */

export type OrganizationCard = {
  id: string;
  label: string;
  localizedLabels?: Record<string, string> | null;
  parentOrganizationId?: string | null;
};

const ACRONYM = /\b[A-Z][A-Z&]{1,7}\b/g;
// Leading unit words that name the same kind of unit. "Graduate school" is a different unit.
const UNIT_PREFIX = /^(?:the\s+)?(?:(graduate)\s+)?(?:school|faculty|college|division)\s+of\s+/;

function plain(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/&/g, " and ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** Comparable core of one name part, e.g. "unit:urban studies and economics". */
function partKey(part: string) {
  const text = plain(part);
  if (!text) return "";
  const unit = text.match(UNIT_PREFIX);
  if (!unit) return `name:${text}`;
  return `${unit[1] ? "graduate" : "unit"}:${text.slice(unit[0].length)}`;
}

/** Name parts split at commas, slashes and line breaks; each part keyed separately. */
export function organizationNameKeys(value: string): string[] {
  return [...new Set(value.normalize("NFKC").split(/[,，、/\n]| - /).map(partKey).filter(Boolean))];
}

/** Acronyms stated in the name, e.g. "SPSE" from "Faculty of ... (SPSE)". */
export function organizationAcronyms(value: string): string[] {
  return [...new Set((value.normalize("NFKC").match(ACRONYM) ?? []).filter(token => token.length >= 3))];
}

function cardNames(card: OrganizationCard) {
  return [card.label, ...Object.values(card.localizedLabels ?? {})].filter((name): name is string => typeof name === "string" && Boolean(name.trim()));
}

/**
 * Position of the text part that names this card (0 = leading, most specific),
 * or -1 when it does not. A stated acronym counts as leading.
 */
function matchRank(text: string, card: OrganizationCard): number {
  const textKeys = organizationNameKeys(text);
  const textAcronyms = new Set(organizationAcronyms(text));
  let best = -1;
  for (const name of cardNames(card)) {
    // The card's own leading part is its identity; trailing parts are usually its parent.
    const index = textKeys.indexOf(organizationNameKeys(name)[0] ?? "");
    if (index >= 0 && (best < 0 || index < best)) best = index;
    if (organizationAcronyms(name).some(acronym => textAcronyms.has(acronym))) best = 0;
  }
  return best;
}

const NAME_PARTS = /[,，、/\n]| - /;
const INSTITUTION = /\b(?:university|institute|college)\b|大学|大學/i;
// Registry labels that carry no name: hollin.ac.jp, mail.u-tokyo.ac.jp, example.co.jp.
const DOMAIN_NOISE = new Set(["www", "mail", "ac", "co", "ne", "or", "go", "ed", "edu", "com", "org", "net", "jp", "uk", "cn", "kr", "au"]);

/**
 * The parent institution a unit's text names after the unit, e.g. "Hollin
 * University" in "School of Urban Studies & Economics, Hollin University".
 * Undefined when the text names no unit-before-institution pair.
 */
export function parentInstitutionName(value: string): string | undefined {
  const parts = value.normalize("NFKC").split(NAME_PARTS).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2) return undefined;
  const last = parts[parts.length - 1];
  if (!INSTITUTION.test(last) || UNIT_PREFIX.test(plain(last))) return undefined;
  return last;
}

/** The distinctive name label of a bare domain ("hollin.jp" → "hollin"), or undefined for ordinary text. */
export function organizationDomainStem(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(text)) return undefined;
  const stem = text.split(".").filter(label => !DOMAIN_NOISE.has(label)).pop();
  return stem && stem.length >= 4 ? stem : undefined;
}

/**
 * The one top-level card a bare domain such as "hollin.jp" belongs to: a card
 * with no parent whose name has the domain's name as a word ("Hollin
 * University"). A unit card or an ambiguous stem never matches.
 */
export function matchOrganizationByDomain<T extends OrganizationCard>(text: string | null | undefined, cards: readonly T[]): T | undefined {
  const stem = text ? organizationDomainStem(text) : undefined;
  if (!stem) return undefined;
  const matches = cards.filter(card => !card.parentOrganizationId && cardNames(card).some(name => plain(name).split(" ").includes(stem)));
  return matches.length === 1 ? matches[0] : undefined;
}

/** True when `text` names this organization card. */
export function organizationTextMatchesCard(text: string, card: OrganizationCard): boolean {
  return matchRank(text, card) >= 0;
}

/**
 * The single card `text` names. When several match, the one named by the
 * leading (most specific) part wins, then a unit over its own ancestors; any
 * other ambiguity returns undefined rather than guessing.
 */
export function matchOrganizationCard<T extends OrganizationCard>(text: string | null | undefined, cards: readonly T[]): T | undefined {
  if (!text?.trim()) return undefined;
  const ranked = cards.map(card => ({ card, rank: matchRank(text, card) })).filter(entry => entry.rank >= 0);
  if (!ranked.length) return undefined;
  const leading = Math.min(...ranked.map(entry => entry.rank));
  const matches = ranked.filter(entry => entry.rank === leading).map(entry => entry.card);
  if (matches.length === 1) return matches[0];
  const byId = new Map(cards.map(card => [card.id, card]));
  const ancestors = (card: T) => {
    const seen = new Set<string>();
    for (let parent = card.parentOrganizationId; parent && !seen.has(parent); parent = byId.get(parent)?.parentOrganizationId) seen.add(parent);
    return seen;
  };
  const specific = matches.filter(card => matches.every(other => other.id === card.id || ancestors(card).has(other.id)));
  return specific.length === 1 ? specific[0] : undefined;
}
