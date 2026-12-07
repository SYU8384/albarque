import type { EmailTriageRuleProposal, MailStatus } from "./types";

export function similarEmailRuleDraft(matchType: string | null, matchValue: string | null, view: string | null): EmailTriageRuleProposal | null {
  if ((matchType !== "list_id" && matchType !== "exact_sender") || !matchValue?.trim() || matchValue.length > 1000) return null;
  if (!view || !["suggestions", "important", "waiting", "fyi", "done", "spam", "trash"].includes(view)) return null;
  return {
    groups: [{ conditions: [{ matchType, matchValue: matchValue.trim() }] }],
    target: { kind: "workflow", view: view as MailStatus },
    originalIntent: "", summary: "", warnings: [],
  };
}
