import type { CanonicalMemoryEntry, CanonicalMemorySection } from "./types";

export const SINGLE_AGENTS_TITLE = "AGENTS.md";

export const LEGACY_CANONICAL_ROOT_TITLES = [
  "IDENTITY.md",
  "SOUL.md",
  "USER.md",
  "TOOLS.md",
  "HEARTBEAT.md",
  "MEMORY.md"
] as const;

const SINGLE_AGENTS_GENERATED_START = "<!-- albarque-promoted-memory:start -->";
const SINGLE_AGENTS_GENERATED_END = "<!-- albarque-promoted-memory:end -->";

export const singleAgentsSections: Array<{
  section: CanonicalMemorySection;
  label: string;
  description: string;
}> = [
  { section: "manager_identity", label: "Manager identity", description: "Who the manager is and what role it plays for the user." },
  { section: "communication_style", label: "Communication style", description: "Voice, tone, reply style, and user-facing preferences." },
  { section: "operating_rules", label: "Operating rules", description: "Durable rules for behavior, approval, privacy, and execution." },
  { section: "user_profile", label: "User profile", description: "Stable facts about the user, business, audience, and goals." },
  { section: "preferences", label: "Preferences", description: "Durable preferences, boundaries, and working style." },
  { section: "tools", label: "Tools & Connections", description: "Tool conventions and connector-relevant memory." },
  { section: "durable_memory", label: "Durable Memory", description: "Long-lived decisions, commitments, context, and relationship facts." },
  { section: "routines", label: "Routines", description: "Explicit standing checks and recurring reminders." }
];

// The canonical document retains operational sections for the runtime, but the
// product only presents memories the user can meaningfully review and manage.
export const personalMemorySections = [
  { section: "user_profile", label: "About you", description: "The stable context that helps your manager support you." },
  { section: "preferences", label: "Preferences", description: "How you prefer to work, communicate, and make decisions." },
  { section: "durable_memory", label: "Important context", description: "Long-lived decisions, commitments, and details worth keeping." }
] as const satisfies ReadonlyArray<{
  section: CanonicalMemorySection;
  label: string;
  description: string;
}>;

export function isSingleAgentsTitle(title: string) {
  return title.trim().toLowerCase() === SINGLE_AGENTS_TITLE.toLowerCase();
}

export function isLegacyCanonicalRootTitle(title: string) {
  const lower = title.trim().toLowerCase();
  return LEGACY_CANONICAL_ROOT_TITLES.some((legacyTitle) => legacyTitle.toLowerCase() === lower);
}

export function normalizeCanonicalMemorySection(section: string): CanonicalMemorySection {
  if (section === "about_you") return "user_profile";
  if (section === "manager_instructions") return "operating_rules";
  if (singleAgentsSections.some((item) => item.section === section)) {
    return section as CanonicalMemorySection;
  }
  return "durable_memory";
}

export function buildSingleAgentsDocument(input: {
  baseBody?: string;
  entries?: CanonicalMemoryEntry[];
}) {
  const baseBody = stripRetiredRoutinesSection(normalizeBaseAgentsBody(input.baseBody));
  const generated = buildGeneratedPromotedMemoryBlock((input.entries ?? []).filter((entry) => entry.status === "active" && entry.section !== "routines"));
  return [stripGeneratedPromotedMemoryBlock(baseBody).trim(), generated].filter(Boolean).join("\n\n");
}

function stripGeneratedPromotedMemoryBlock(bodyMd: string) {
  const start = bodyMd.indexOf(SINGLE_AGENTS_GENERATED_START);
  const end = bodyMd.indexOf(SINGLE_AGENTS_GENERATED_END);
  if (start === -1 || end === -1 || end < start) return bodyMd;
  return `${bodyMd.slice(0, start).trimEnd()}\n\n${bodyMd.slice(end + SINGLE_AGENTS_GENERATED_END.length).trimStart()}`.trim();
}

function stripRetiredRoutinesSection(bodyMd: string) {
  return bodyMd
    .replace(/^## Routines\s*$[\s\S]*?(?=^##\s|(?![\s\S]))/gim, "")
    .replace(/^## 例行任务\s*$[\s\S]*?(?=^##\s|(?![\s\S]))/gim, "")
    .trim();
}

function normalizeBaseAgentsBody(bodyMd?: string) {
  const trimmed = bodyMd?.trim();
  if (trimmed) return trimmed;
  return [
    "# AGENTS.md",
    "",
    "## Manager identity",
    "- Albarque is the user's private creator/business manager.",
    "",
    "## Communication style",
    "- Be concise, practical, and explicit about recommendations versus approvals.",
    "",
    "## Operating rules",
    "- Approval-first: propose changes before acting.",
    "- Privacy-first: never store secrets, raw private email bodies, or sensitive personal data unless explicitly requested.",
    "",
    "## User profile",
    "- No user profile has been captured yet.",
    "",
    "## Preferences",
    "- No durable preferences have been captured yet.",
    "",
    "## Tools & Connections",
    "- Treat connector status in Albarque as the source of truth.",
    "",
    "## Durable Memory",
    "- No durable memory has been promoted yet."
  ].join("\n");
}

function buildGeneratedPromotedMemoryBlock(entries: CanonicalMemoryEntry[]) {
  const lines = [
    SINGLE_AGENTS_GENERATED_START,
    "## Promoted durable knowledge",
    "",
    "These itemized entries are generated from Albarque's reviewed memory records. Edit them in the Memory review UI.",
    ""
  ];

  for (const section of [...singleAgentsSections].filter((section) => section.section !== "routines").sort((a,b) => {
    const rank = (id: string) => id === "user_profile" ? 0 : id === "preferences" ? 1 : 2;
    return rank(a.section) - rank(b.section);
  })) {
    const sectionEntries = entries.filter((entry) => normalizeCanonicalMemorySection(entry.section) === section.section);
    lines.push(`### ${section.label}`);
    if (sectionEntries.length === 0) {
      lines.push("- No promoted items.");
    } else {
      for (const entry of sectionEntries) {
        const promotedAt = formatMemoryDate(entry.lastReviewedAt ?? entry.updatedAt ?? entry.createdAt);
        const source = entry.sourceLabel || entry.createdBy;
        lines.push(`- ${entry.bodyMd}`);
        lines.push(`  - promoted: ${promotedAt}; source: ${source}; confidence: ${entry.confidence}`);
      }
    }
    lines.push("");
  }

  lines.push(SINGLE_AGENTS_GENERATED_END);
  return lines.join("\n").trim();
}

function formatMemoryDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}
