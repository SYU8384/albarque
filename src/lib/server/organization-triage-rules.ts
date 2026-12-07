import { createHash } from "node:crypto";
import type {
  EmailTriagePriority,
  EmailTriageRuleConditionGroup,
  EmailTriageRuleMatchType,
  MailStatus
} from "@/lib/types";

const ORGANIZATION_RULE_WORKFLOWS = ["suggestions", "important", "waiting", "fyi"] as const;
export type OrganizationRuleWorkflow = (typeof ORGANIZATION_RULE_WORKFLOWS)[number];
export type OrganizationRuleSource = "manual" | "reported_feedback" | "observed_signal" | "migration";
export type OrganizationRuleStatus = "proposed" | "active" | "needs_review" | "disabled" | "rejected" | "superseded";

type OrganizationRuleEffect = {
  workflow?: OrganizationRuleWorkflow;
  priority?: EmailTriagePriority;
};

export type OrganizationRuleDefinition = {
  intent: string;
  groups: EmailTriageRuleConditionGroup[];
  effect: OrganizationRuleEffect;
};

export type OrganizationRuleMessageEvidence = {
  normalizedFromEmail?: string | null;
  authenticatedSender?: string | null;
  authenticatedDomain?: string | null;
  listId?: string | null;
  subject: string;
  text: string;
};

export type OrganizationRuleProtectedMessageState = {
  matchedRuleId?: string | null;
  classifierSource?: string | null;
  disposition?: string | null;
  lockedFields?: string[] | null;
};

export function organizationRuleProtectionReason(message: OrganizationRuleProtectedMessageState) {
  if (message.matchedRuleId || message.classifierSource === "user" || message.classifierSource === "user_rule") {
    return "Personal rule or explicit user state takes precedence.";
  }
  if (message.disposition && message.disposition !== "inbox") {
    return "Only Inbox mail is eligible for organization routing.";
  }
  const locked = new Set(message.lockedFields ?? []);
  return locked.has("queue") || locked.has("priority") || locked.has("disposition")
    ? "User-locked triage fields take precedence." : null;
}

const SAFE_MATCH_TYPES = new Set<EmailTriageRuleMatchType>([
  "authenticated_sender",
  "authenticated_domain",
  "list_id",
  "subject_contains",
  "text_contains"
]);

const PRIORITIES = new Set<EmailTriagePriority>(["high", "medium", "low"]);

export function normalizeOrganizationRuleDefinition(input: {
  intent: string;
  groups: EmailTriageRuleConditionGroup[];
  effect: { workflow?: MailStatus | string | null; priority?: EmailTriagePriority | string | null };
}): OrganizationRuleDefinition {
  const intent = input.intent?.trim().replace(/\s+/g, " ");
  if (!intent || intent.length > 2_000) throw new Error("A plain-language intent of 2,000 characters or fewer is required.");
  if (!Array.isArray(input.groups) || input.groups.length < 1 || input.groups.length > 3) {
    throw new Error("An organization rule needs one to three OR groups.");
  }
  const groups = input.groups.map((group) => {
    if (!Array.isArray(group.conditions) || group.conditions.length < 1 || group.conditions.length > 4) {
      throw new Error("Each AND group needs one to four conditions.");
    }
    return {
      conditions: group.conditions.map((condition) => {
        if (!SAFE_MATCH_TYPES.has(condition.matchType)) {
          throw new Error("Organization rules require verified sender, authenticated domain, mailing list, subject, or message conditions.");
        }
        const matchValue = normalizeConditionValue(condition.matchType, condition.matchValue);
        if (!matchValue) throw new Error("Rule conditions must not be empty.");
        return { matchType: condition.matchType, matchValue };
      })
    };
  });
  const workflow = input.effect?.workflow ?? undefined;
  if (workflow !== undefined && !ORGANIZATION_RULE_WORKFLOWS.includes(workflow as OrganizationRuleWorkflow)) {
    throw new Error("Organization rules must route to a non-destructive Inbox workflow.");
  }
  const priority = input.effect?.priority ?? undefined;
  if (priority !== undefined && !PRIORITIES.has(priority as EmailTriagePriority)) {
    throw new Error("Organization rule priority must be high, medium, low, or automatic.");
  }
  if (workflow === undefined && priority === undefined) throw new Error("Select an Inbox route or a priority.");
  return {
    intent,
    groups,
    effect: {
      ...(workflow ? { workflow: workflow as OrganizationRuleWorkflow } : {}),
      ...(priority ? { priority: priority as EmailTriagePriority } : {})
    }
  };
}

export function definitionFingerprint(definition: OrganizationRuleDefinition) {
  return createHash("sha256").update(JSON.stringify({
    intent: definition.intent.trim().replace(/\s+/g, " "),
    groups: definition.groups,
    effect: definition.effect
  })).digest("hex");
}

export function organizationRuleMatchesMessage(
  definition: OrganizationRuleDefinition,
  message: OrganizationRuleMessageEvidence
) {
  return definition.groups.some((group) => group.conditions.every((condition) => {
    const expected = condition.matchValue;
    if (condition.matchType === "authenticated_sender") {
      return normalizeAddress(message.authenticatedSender) === expected;
    }
    if (condition.matchType === "authenticated_domain") {
      return normalizeDomain(message.authenticatedDomain) === expected;
    }
    if (condition.matchType === "list_id") {
      return normalizeListId(message.listId) === expected;
    }
    if (condition.matchType === "subject_contains") {
      return message.subject.toLowerCase().includes(expected);
    }
    if (condition.matchType === "text_contains") {
      return message.text.toLowerCase().includes(expected);
    }
    return false;
  }));
}

export function classifyOrganizationRuleOverlap(
  left: OrganizationRuleDefinition,
  right: OrganizationRuleDefinition
): "none" | "same_effect" | "divergent_effect" {
  const leftGroups = new Set(left.groups.map(groupSignature));
  if (!right.groups.some((group) => leftGroups.has(groupSignature(group)))) return "none";
  return effectsEqual(left.effect, right.effect) ? "same_effect" : "divergent_effect";
}

export function legacyOrganizationRuleDisposition(input: {
  matchType: string;
  disposition: string;
}): "preserve_active" | "disable_for_review" {
  if (input.matchType === "sender_domain") return "disable_for_review";
  if (input.disposition !== "inbox") return "disable_for_review";
  return "preserve_active";
}

function normalizeConditionValue(matchType: EmailTriageRuleMatchType, value: string) {
  const raw = value?.trim();
  if (!raw) return "";
  if (matchType === "authenticated_sender") return normalizeAddress(raw) ?? "";
  if (matchType === "authenticated_domain") return normalizeDomain(raw) ?? "";
  if (matchType === "list_id") return normalizeListId(raw) ?? "";
  return raw.toLowerCase().replace(/\s+/g, " ").slice(0, 300);
}

function normalizeAddress(value?: string | null) {
  if (!value) return undefined;
  const address = value.match(/<([^>]+)>/)?.[1] ?? value;
  const normalized = address.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : undefined;
}

function normalizeDomain(value?: string | null) {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase().replace(/^@/, "");
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(normalized) ? normalized : undefined;
}

function normalizeListId(value?: string | null) {
  const normalized = value?.trim().toLowerCase().replace(/^<|>$/g, "");
  return normalized || undefined;
}

function groupSignature(group: EmailTriageRuleConditionGroup) {
  return JSON.stringify(group.conditions.map((condition) => `${condition.matchType}:${condition.matchValue}`).sort());
}

function effectsEqual(left: OrganizationRuleEffect, right: OrganizationRuleEffect) {
  return left.workflow === right.workflow && (left.priority ?? null) === (right.priority ?? null);
}
