/**
 * Pure proposal-identity and evidence projection helpers. Persistence and
 * approval stay server-owned; these functions make matching decisions explicit
 * and testable before a candidate reaches storage.
 */

type ProposalSourceType = "email" | "chat" | "note" | "manual" | "system";

export type ProposalSource = {
  id: string;
  type: ProposalSourceType;
  conversationKey?: string;
  sender?: string;
  subject?: string;
  receivedAt?: string;
  label?: string;
};

type ProposalFieldEvidence = {
  field: string;
  sourceId: string;
  excerpt: string;
  value?: unknown;
  confidence?: number;
};

type ProposalConflict = {
  field: string;
  existingValue: unknown;
  incomingValue: unknown;
};

export type ProposalCandidate = {
  candidateId: string;
  kind: string;
  operation: "create" | "update" | "upsert" | "knowledge";
  fields: Record<string, unknown>;
  source: ProposalSource;
  fieldEvidence?: ProposalFieldEvidence[];
  aliases?: string[];
  existingObjectId?: string;
  verifiedExternalId?: string;
  parentIdentity?: string;
  actionIdentity?: string;
  userEditedFields?: string[];
};

export type IntegratedProposal = {
  id: string;
  kind: string;
  operation: ProposalCandidate["operation"];
  topicKey: string;
  fields: Record<string, unknown>;
  sources: ProposalSource[];
  sourceCount: number;
  fieldEvidence: ProposalFieldEvidence[];
  userEditedFields: string[];
  conflicts: ProposalConflict[];
  candidateIds: string[];
};

type ProposalMatchCandidate = {
  id: string;
  proposalId: string;
  candidateProposalId: string;
  status: "possible" | "merged" | "kept_separate";
  reason: "similar_title" | "manual";
};

export type ProposalConversationSummary = {
  conversationKey: string;
  sender: string;
  subject: string;
  messageCount: number;
  proposalCount: number;
  proposalIds: string[];
  sourceIds: string[];
  latestReceivedAt?: string;
};

export function normalizeProposalIdentity(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[^\p{L}\p{N}:@/._-]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function canonicalProposalIdentity(candidate: ProposalCandidate) {
  if (candidate.existingObjectId?.trim()) {
    return `object:${normalizeProposalIdentity(candidate.existingObjectId)}`;
  }
  if (candidate.verifiedExternalId?.trim()) {
    return `external:${normalizeProposalIdentity(candidate.verifiedExternalId)}`;
  }
  if (candidate.kind === "task" && candidate.parentIdentity && candidate.actionIdentity) {
    return `parent:${normalizeProposalIdentity(candidate.parentIdentity)}:action:${normalizeProposalIdentity(candidate.actionIdentity)}`;
  }
  const alias = candidate.aliases
    ?.map(normalizeProposalIdentity)
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right))[0];
  return alias ? `alias:${alias}` : `candidate:${candidate.candidateId}`;
}

export function mergeUnlockedProposalFields(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  userEditedFields: string[],
) {
  const locked = new Set(userEditedFields);
  const fields = { ...existing };
  const conflicts: ProposalConflict[] = [];
  for (const [field, incomingValue] of Object.entries(incoming)) {
    const existingValue = fields[field];
    if (locked.has(field)) {
      if (
        existingValue !== undefined &&
        incomingValue !== undefined &&
        !sameJsonValue(existingValue, incomingValue)
      ) {
        conflicts.push({ field, existingValue, incomingValue });
      }
      continue;
    }
    if (incomingValue !== undefined && incomingValue !== null && incomingValue !== "") {
      fields[field] = incomingValue;
    }
  }
  return { fields, conflicts };
}

/**
 * Facts whose disagreement between sources is worth a review. Prose (reasons,
 * summaries, notes, evidence lists) and titles drift with every extraction
 * and are never a conflict.
 */
const CONFLICT_FACT_FIELDS = new Set([
  "email",
  "organization",
  "organizationRole",
  "organizationParentName",
  "startsAt",
  "endsAt",
  "dueAt",
  "location",
]);

function factValues(field: string, value: unknown): Array<[string, string]> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, nested]) =>
      CONFLICT_FACT_FIELDS.has(key) && (typeof nested === "string" || typeof nested === "number") && String(nested).trim()
        ? [[key, String(nested).trim()] as [string, string]]
        : [],
    );
  }
  const leaf = field.split(".").at(-1) ?? field;
  return CONFLICT_FACT_FIELDS.has(leaf) && (typeof value === "string" || typeof value === "number") && String(value).trim()
    ? [[leaf, String(value).trim()]]
    : [];
}

/**
 * Sources that state different values for the same fact. Values are compared
 * after Unicode, case and whitespace normalization; each fact is reported once
 * with every distinct value.
 */
export function proposalEvidenceConflicts(
  evidence: Array<{ field: string; value?: unknown }>,
): Array<{ field: string; values: string[] }> {
  const byFact = new Map<string, Map<string, string>>();
  for (const item of evidence) {
    for (const [fact, value] of factValues(item.field, item.value)) {
      const key = value.normalize("NFKC").toLocaleLowerCase("en-US").replace(/\s+/gu, " ");
      const values = byFact.get(fact) ?? new Map<string, string>();
      if (!values.has(key)) values.set(key, value);
      byFact.set(fact, values);
    }
  }
  return [...byFact.entries()]
    .filter(([, values]) => values.size > 1)
    .map(([field, values]) => ({ field, values: [...values.values()] }));
}

export function integrateProposalCandidates(candidates: ProposalCandidate[]) {
  const proposalsByIdentity = new Map<string, IntegratedProposal>();

  for (const candidate of candidates) {
    const topicKey = canonicalProposalIdentity(candidate);
    const identity = `${candidate.kind}:${topicKey}`;
    const existing = proposalsByIdentity.get(identity);
    if (!existing) {
      proposalsByIdentity.set(identity, {
        id: stableProposalId(candidate.kind, topicKey),
        kind: candidate.kind,
        operation: candidate.operation,
        topicKey,
        fields: { ...candidate.fields },
        sources: [candidate.source],
        sourceCount: 1,
        fieldEvidence: [...(candidate.fieldEvidence ?? [])],
        userEditedFields: [...new Set(candidate.userEditedFields ?? [])],
        conflicts: [],
        candidateIds: [candidate.candidateId],
      });
      continue;
    }

    const lockedFields = [
      ...new Set([...existing.userEditedFields, ...(candidate.userEditedFields ?? [])]),
    ];
    const merged = mergeUnlockedProposalFields(existing.fields, candidate.fields, lockedFields);
    existing.fields = merged.fields;
    existing.conflicts.push(...merged.conflicts);
    existing.userEditedFields = lockedFields;
    existing.sources = uniqueSources([...existing.sources, candidate.source]);
    existing.sourceCount = existing.sources.length;
    existing.fieldEvidence.push(...(candidate.fieldEvidence ?? []));
    existing.candidateIds.push(candidate.candidateId);
  }

  const proposals = [...proposalsByIdentity.values()];
  return {
    proposals,
    matchCandidates: findPossibleMatches(proposals),
  };
}

export function buildProposalConversationSummaries(
  proposals: IntegratedProposal[],
  senderFilter?: string,
) {
  const normalizedSender = normalizeEmail(senderFilter);
  const conversations = new Map<string, {
    conversationKey: string;
    sender: string;
    subject: string;
    proposalIds: Set<string>;
    sourceIds: Set<string>;
    latestReceivedAt?: string;
  }>();

  for (const proposal of proposals) {
    for (const source of proposal.sources) {
      if (source.type !== "email" || !source.conversationKey) continue;
      if (normalizedSender && normalizeEmail(source.sender) !== normalizedSender) continue;
      const current = conversations.get(source.conversationKey) ?? {
        conversationKey: source.conversationKey,
        sender: source.sender ?? "Unknown sender",
        subject: source.subject ?? "Untitled conversation",
        proposalIds: new Set<string>(),
        sourceIds: new Set<string>(),
        latestReceivedAt: source.receivedAt,
      };
      current.proposalIds.add(proposal.id);
      current.sourceIds.add(source.id);
      if ((source.receivedAt ?? "") > (current.latestReceivedAt ?? "")) {
        current.latestReceivedAt = source.receivedAt;
        current.sender = source.sender ?? current.sender;
        current.subject = source.subject ?? current.subject;
      }
      conversations.set(source.conversationKey, current);
    }
  }

  return [...conversations.values()]
    .map<ProposalConversationSummary>((conversation) => ({
      conversationKey: conversation.conversationKey,
      sender: conversation.sender,
      subject: conversation.subject,
      messageCount: conversation.sourceIds.size,
      proposalCount: conversation.proposalIds.size,
      proposalIds: [...conversation.proposalIds],
      sourceIds: [...conversation.sourceIds],
      latestReceivedAt: conversation.latestReceivedAt,
    }))
    .sort((left, right) =>
      (right.latestReceivedAt ?? "").localeCompare(left.latestReceivedAt ?? ""),
    );
}

function findPossibleMatches(proposals: IntegratedProposal[]) {
  const matches: ProposalMatchCandidate[] = [];
  for (let leftIndex = 0; leftIndex < proposals.length; leftIndex += 1) {
    const left = proposals[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < proposals.length; rightIndex += 1) {
      const right = proposals[rightIndex];
      if (left.kind !== right.kind || !similarTitle(left.fields.title, right.fields.title)) continue;
      matches.push({
        id: `match:${left.id}:${right.id}`,
        proposalId: left.id,
        candidateProposalId: right.id,
        status: "possible",
        reason: "similar_title",
      });
    }
  }
  return matches;
}

function similarTitle(leftValue: unknown, rightValue: unknown) {
  if (typeof leftValue !== "string" || typeof rightValue !== "string") return false;
  const left = normalizeProposalIdentity(leftValue);
  const right = normalizeProposalIdentity(rightValue);
  if (!left || !right || left === right) return false;
  return left.includes(right) || right.includes(left);
}

function stableProposalId(kind: string, topicKey: string) {
  return `proposal:${normalizeProposalIdentity(kind)}:${topicKey}`;
}

function uniqueSources(sources: ProposalSource[]) {
  const unique = new Map<string, ProposalSource>();
  for (const source of sources) unique.set(`${source.type}:${source.id}`, source);
  return [...unique.values()];
}

function normalizeEmail(value?: string) {
  return value?.trim().toLocaleLowerCase("en-US") ?? "";
}

function sameJsonValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}
