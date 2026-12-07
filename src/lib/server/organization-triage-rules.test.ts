import { describe, expect, it } from "vitest";
import {
  classifyOrganizationRuleOverlap,
  definitionFingerprint,
  legacyOrganizationRuleDisposition,
  normalizeOrganizationRuleDefinition,
  organizationRuleMatchesMessage,
  organizationRuleProtectionReason
} from "./organization-triage-rules";

describe("organization triage rule policy", () => {
  const safeDefinition = {
    intent: "Route authenticated university announcements to Important",
    groups: [{
      conditions: [
        { matchType: "authenticated_domain" as const, matchValue: "HOLLIN.JP" },
        { matchType: "subject_contains" as const, matchValue: "Seminar" }
      ]
    }],
    effect: { workflow: "important" as const, priority: "high" as const }
  };

  it("normalizes safe AND/OR definitions and produces a stable fingerprint", () => {
    const first = normalizeOrganizationRuleDefinition(safeDefinition);
    const second = normalizeOrganizationRuleDefinition({
      ...safeDefinition,
      intent: "  Route authenticated university announcements to Important  ",
      groups: [{ conditions: [
        { matchType: "authenticated_domain", matchValue: "hollin.jp" },
        { matchType: "subject_contains", matchValue: "Seminar" }
      ] }]
    });

    expect(first.groups).toEqual([{ conditions: [
      { matchType: "authenticated_domain", matchValue: "hollin.jp" },
      { matchType: "subject_contains", matchValue: "seminar" }
    ] }]);
    expect(definitionFingerprint(first)).toBe(definitionFingerprint(second));
  });

  it("requires a real effect and keeps priority-only previews distinct from routing previews", () => {
    const priorityOnly = normalizeOrganizationRuleDefinition({ ...safeDefinition, effect: { workflow: null, priority: "high" } });
    const routed = normalizeOrganizationRuleDefinition(safeDefinition);
    expect(priorityOnly.effect).toEqual({ priority: "high" });
    expect(definitionFingerprint(priorityOnly)).not.toBe(definitionFingerprint(routed));
    expect(classifyOrganizationRuleOverlap(priorityOnly, routed)).toBe("divergent_effect");
    expect(() => normalizeOrganizationRuleDefinition({ ...safeDefinition, effect: {} })).toThrow("route or a priority");
    expect(() => normalizeOrganizationRuleDefinition({ ...safeDefinition, effect: { workflow: "trash", priority: "high" } })).toThrow("Inbox workflow");
  });

  it("rejects unauthenticated sender conditions and destructive workflow effects", () => {
    expect(() => normalizeOrganizationRuleDefinition({
      ...safeDefinition,
      groups: [{ conditions: [{ matchType: "exact_sender", matchValue: "person@example.com" }] }]
    })).toThrow("verified sender");

    expect(() => normalizeOrganizationRuleDefinition({
      ...safeDefinition,
      effect: { workflow: "trash" }
    })).toThrow("Inbox workflow");
  });

  it("matches AND conditions inside either OR group using authenticated evidence", () => {
    const definition = normalizeOrganizationRuleDefinition({
      ...safeDefinition,
      groups: [
        safeDefinition.groups[0],
        { conditions: [{ matchType: "list_id", matchValue: "announce.example.org" }] }
      ]
    });

    expect(organizationRuleMatchesMessage(definition, {
      normalizedFromEmail: "office@hollin.jp",
      authenticatedSender: "office@hollin.jp",
      authenticatedDomain: "hollin.jp",
      subject: "Seminar registration",
      text: "Details"
    })).toBe(true);
    expect(organizationRuleMatchesMessage(definition, {
      normalizedFromEmail: "spoof@hollin.jp",
      subject: "Seminar registration",
      text: "Details"
    })).toBe(false);
    expect(organizationRuleMatchesMessage(definition, {
      normalizedFromEmail: "list@example.org",
      listId: "announce.example.org",
      subject: "Digest",
      text: "Details"
    })).toBe(true);
  });

  it("protects personal rules, explicit state, user locks, and non-Inbox mail", () => {
    expect(organizationRuleProtectionReason({ matchedRuleId: "personal-1" })).toMatch(/Personal rule/);
    expect(organizationRuleProtectionReason({ classifierSource: "user" })).toMatch(/explicit user state/);
    expect(organizationRuleProtectionReason({ lockedFields: ["priority"] })).toMatch(/User-locked/);
    expect(organizationRuleProtectionReason({ disposition: "trash" })).toMatch(/Only Inbox/);
    expect(organizationRuleProtectionReason({ disposition: "inbox", lockedFields: [] })).toBeNull();
  });

  it("allows same-effect overlap and blocks divergent overlap", () => {
    const current = normalizeOrganizationRuleDefinition(safeDefinition);
    expect(classifyOrganizationRuleOverlap(current, current)).toBe("same_effect");
    expect(classifyOrganizationRuleOverlap(current, normalizeOrganizationRuleDefinition({
      ...safeDefinition,
      effect: { workflow: "fyi", priority: "low" }
    }))).toBe("divergent_effect");
  });

  it("disables destructive and unauthenticated-domain legacy rules for review", () => {
    expect(legacyOrganizationRuleDisposition({ matchType: "sender_domain", disposition: "inbox" })).toBe("disable_for_review");
    expect(legacyOrganizationRuleDisposition({ matchType: "authenticated_domain", disposition: "spam" })).toBe("disable_for_review");
    expect(legacyOrganizationRuleDisposition({ matchType: "authenticated_domain", disposition: "inbox" })).toBe("preserve_active");
  });
});
