import { billProblems, EXPENSE_BOOK, paymentLinkProblem } from "./bills";
import type { RecordData } from "./records";

type Lookup = (collection: string, id: string) => Promise<{ id: string; data: RecordData } | undefined>;

/**
 * Rules an Official extension adds to its own records, beyond what its manifest
 * declares. The record store looks them up by extension id, so the shared
 * engine itself has no extension-specific checks.
 */
export type RecordRules = {
  /** Problems with a full record about to be written. */
  check?(collection: string, data: RecordData): string[];
  /** Problems with a patch, given the current record and a way to read others. */
  checkPatch?(collection: string, current: RecordData, patch: RecordData, get: Lookup): Promise<string[]>;
};

const rules: Record<string, RecordRules> = {
  [EXPENSE_BOOK]: {
    check: billProblems,
    async checkPatch(collection, current, patch, get) {
      if (collection !== "expenses" || typeof patch.bill_id !== "string") return [];
      const problem = paymentLinkProblem(current, patch.bill_id, await get("bills", patch.bill_id));
      return problem ? [problem] : [];
    },
  },
};

export function recordRules(extensionId: string): RecordRules | undefined {
  return Object.hasOwn(rules, extensionId) ? rules[extensionId] : undefined;
}
