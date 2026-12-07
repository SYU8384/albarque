export const opportunityScoutLimits = {
  runMinutes: 12,
  searches: 20,
  fetches: 40,
  rawProspects: 30,
  targetCandidates: 10,
  transientRetries: 2
} as const;

type OutreachFit = "strong" | "possible" | "weak";
type OutreachCandidateStatus = "staged" | "shortlisted" | "rejected";
type OutreachContactReadiness = "outreach_ready" | "discovery" | "no_public_contact";
type OutreachSourceKind = "web" | "marketplace" | "manual";

export type OutreachBriefInput = {
  title?: string;
  rawRequest: string;
  location?: string | null;
  collaborationTypes?: string[];
  topics?: string[];
  channels?: string[];
  audienceFit?: string | null;
  deliverables?: string[];
  compensationTypes?: string[];
  minimumRate?: number | null;
  rateCurrency?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  exclusions?: string[];
  preferences?: string[];
};

export type StructuredOutreachBrief = Required<
  Omit<OutreachBriefInput, "minimumRate" | "startsAt" | "endsAt" | "location" | "audienceFit" | "rateCurrency">
> & {
  location: string | null;
  audienceFit: string | null;
  minimumRate: number | null;
  rateCurrency: string | null;
  startsAt: string | null;
  endsAt: string | null;
  structuringStatus: "draft" | "structured" | "needs_review";
};

export type OutreachEvidence = {
  id: string;
  evidenceKind: "public_web" | "official_api" | "licensed_data" | "human_review";
  url: string;
  title: string;
  publisher?: string | null;
  excerpt: string;
  publishedAt?: string | null;
  retrievedAt: string;
};

export type OutreachClaim = {
  id: string;
  claimType: string;
  value: unknown;
  verificationStatus: "verified" | "unknown" | "conflicting";
  observedAt?: string | null;
  evidenceIds: string[];
};

export type OutreachCandidate = {
  id: string;
  runId: string;
  sourceKind: OutreachSourceKind;
  provider?: string | null;
  externalId?: string | null;
  displayName: string;
  organizationName?: string | null;
  websiteUrl?: string | null;
  normalizedDomain?: string | null;
  summary: string;
  fit: OutreachFit;
  fitReason: string;
  contactReadiness: OutreachContactReadiness;
  publicBusinessEmail?: string | null;
  gaps: string[];
  unknowns: string[];
  status: OutreachCandidateStatus;
  rejectionReason?: string | null;
  contactId?: string | null;
  opportunityId?: string | null;
  evidence: OutreachEvidence[];
  claims: OutreachClaim[];
};

export type OutreachRun = {
  id: string;
  briefId: string;
  status: "queued" | "running" | "completed" | "partial" | "cancel_requested" | "cancelled" | "failed";
  deadlineAt: string;
  targetCount: number;
  searchesUsed: number;
  fetchesUsed: number;
  rawProspectsSeen: number;
  qualifiedCount: number;
  outreachReadyCount: number;
  shortfallReason?: string | null;
  candidates: OutreachCandidate[];
};

export type CompiledOutreachQuery = {
  query: string;
  includedFields: string[];
  redactedFields: string[];
};

const forbiddenSearchText = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:api[_-]?key|password|passwd|secret|access[_-]?token|refresh[_-]?token|authorization)\b/i,
  /(?:^|\s)(?:\/home\/|\/Users\/|[A-Z]:\\|\\\\wsl(?:\.localhost)?\\)/i,
  /\b(?:sk|pk)_[A-Za-z0-9_-]{12,}\b/,
  /\b[A-Fa-f0-9]{32,}\b/
];

const fieldOrder: Array<[keyof StructuredOutreachBrief, string]> = [
  ["location", "location"],
  ["collaborationTypes", "collaboration type"],
  ["topics", "topic"],
  ["channels", "channel"],
  ["audienceFit", "audience fit"],
  ["deliverables", "deliverable"],
  ["compensationTypes", "compensation"],
  ["preferences", "preference"]
];

export function normalizeOutreachBrief(input: OutreachBriefInput): StructuredOutreachBrief {
  const rawRequest = cleanText(input.rawRequest, 3000);
  if (!rawRequest) throw new Error("Describe the collaboration you want to find.");
  const minimumRate = typeof input.minimumRate === "number" && Number.isFinite(input.minimumRate) && input.minimumRate >= 0
    ? input.minimumRate
    : null;
  return {
    title: cleanText(input.title, 120) || "Opportunity search",
    rawRequest,
    location: nullableText(input.location, 160),
    collaborationTypes: cleanList(input.collaborationTypes, 12),
    topics: cleanList(input.topics, 16),
    channels: cleanList(input.channels, 10),
    audienceFit: nullableText(input.audienceFit, 500),
    deliverables: cleanList(input.deliverables, 12),
    compensationTypes: cleanList(input.compensationTypes, 8),
    minimumRate,
    rateCurrency: normalizeCurrency(input.rateCurrency),
    startsAt: normalizeDate(input.startsAt),
    endsAt: normalizeDate(input.endsAt),
    exclusions: cleanList(input.exclusions, 16),
    preferences: cleanList(input.preferences, 16),
    structuringStatus: hasStructuredCriteria(input) ? "structured" : "needs_review"
  };
}

export function compileOutreachQueries(brief: StructuredOutreachBrief): CompiledOutreachQuery[] {
  const values: Array<{ field: string; values: string[] }> = [];
  const redactedFields = new Set<string>();

  for (const [key, label] of fieldOrder) {
    const raw = brief[key];
    const entries = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    const safeEntries = entries.flatMap((entry) => {
      const safe = safeSearchTerm(entry);
      if (!safe) redactedFields.add(label);
      return safe ? [safe] : [];
    });
    if (safeEntries.length) values.push({ field: label, values: safeEntries });
  }

  if (!values.length) {
    throw new Error("The brief needs at least one safe structured topic, location, channel, or collaboration type before research can start.");
  }

  const topicTerms = values.find((item) => item.field === "topic")?.values ?? [];
  const locationTerms = values.find((item) => item.field === "location")?.values ?? [];
  const collaborationTerms = values.find((item) => item.field === "collaboration type")?.values ?? [];
  const channelTerms = values.find((item) => item.field === "channel")?.values ?? [];
  const base = [
    ...topicTerms.slice(0, 3),
    ...collaborationTerms.slice(0, 2),
    ...locationTerms.slice(0, 1)
  ];
  const querySeeds = [
    [...base, "brand partnership", "creator collaboration"],
    [...base, "influencer marketing", "contact"],
    [...topicTerms.slice(0, 2), ...channelTerms.slice(0, 2), ...locationTerms.slice(0, 1), "sponsor"],
    [...base, "ambassador program"],
    [...base, "press", "partnerships"]
  ];

  const compiled = querySeeds
    .map((parts) => unique(parts).join(" ").trim())
    .filter(Boolean)
    .filter((query, index, all) => all.indexOf(query) === index)
    .slice(0, 5)
    .map((query) => ({
      query: query.slice(0, 240),
      includedFields: values.map((item) => item.field),
      redactedFields: [...redactedFields]
    }));

  if (!compiled.length) throw new Error("The brief did not produce a safe research query.");
  return compiled;
}

export function compileCandidateResearchQuery(displayName: string, websiteUrl?: string | null) {
  const safeName = safeSearchTerm(displayName);
  if (!safeName) throw new Error("Candidate name is not safe to use in a search query.");
  const domain = domainFromUrl(websiteUrl);
  return [safeName, domain ? `site:${domain}` : "official", "partnerships contact"].join(" ").slice(0, 240);
}

export function domainFromUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function normalizePublicBusinessEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
  return normalized;
}

export function isPublicHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function safeSearchTerm(value: string) {
  const cleaned = cleanText(value, 120);
  if (!cleaned || forbiddenSearchText.some((pattern) => pattern.test(cleaned))) return "";
  return cleaned.replace(/["'`{}<>\[\]]/g, " ").replace(/\s+/g, " ").trim();
}

function cleanText(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function nullableText(value: unknown, max: number) {
  return cleanText(value, max) || null;
}

function cleanList(value: unknown, maxItems: number) {
  if (!Array.isArray(value)) return [];
  return unique(value.map((item) => cleanText(item, 160)).filter(Boolean)).slice(0, maxItems);
}

function unique(values: string[]) {
  return [...new Set(values.map((value) => value.toLocaleLowerCase()))];
}

function normalizeCurrency(value: unknown) {
  const currency = cleanText(value, 3).toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function normalizeDate(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function hasStructuredCriteria(input: OutreachBriefInput) {
  return Boolean(
    input.location || input.audienceFit || input.minimumRate != null ||
    input.collaborationTypes?.length || input.topics?.length || input.channels?.length ||
    input.deliverables?.length || input.compensationTypes?.length ||
    input.exclusions?.length || input.preferences?.length
  );
}
