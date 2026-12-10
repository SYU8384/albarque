import { billProblems, EXPENSE_BOOK, paymentLinkProblem } from "./bills";
import type { RecordData } from "./records";

type Lookup = (collection: string, id: string) => Promise<{ id: string; data: RecordData } | undefined>;

/**
 * Rules an Official extension adds to its own records, beyond what its manifest
 * declares. The record store looks them up by extension id, so the shared
 * engine itself has no extension-specific checks.
 */
export type RecordRules = {
  /** The record as stored, such as without empty fields an older app version doesn't know. */
  prepare?(collection: string, data: RecordData): RecordData;
  /** Problems with a full record about to be written. */
  check?(collection: string, data: RecordData): string[];
  /** Problems with a patch, given the current record and a way to read others. */
  checkPatch?(collection: string, current: RecordData, patch: RecordData, get: Lookup): Promise<string[]>;
};

const rules: Record<string, RecordRules> = {
  [EXPENSE_BOOK]: {
    // Version 0.1.7 rejects an edit to an expense that holds a field it doesn't know, so an
    // unlinked payment is stored without bill_id and stays editable after a downgrade.
    prepare: (collection, data) => {
      if (collection !== "expenses" || data.bill_id != null || !("bill_id" in data)) return data;
      const { bill_id: _unlinked, ...rest } = data;
      return rest;
    },
    check: billProblems,
    async checkPatch(collection, current, patch, get) {
      if (collection !== "expenses") return [];
      // Check the payment as it will be saved: a new link, or an amount change on a linked payment.
      const next = { ...current, ...patch };
      if (typeof patch.bill_id !== "string") {
        // An amount edit on a linked payment (whose bill may have ended since) only has to stay a payment.
        return current.bill_id && "amount" in patch && !(Number(next.amount) > 0) ? ["A linked payment must stay positive."] : [];
      }
      const problem = paymentLinkProblem(next, current.bill_id, await get("bills", patch.bill_id));
      return problem ? [problem] : [];
    },
  },
};

export function recordRules(extensionId: string): RecordRules | undefined {
  return Object.hasOwn(rules, extensionId) ? rules[extensionId] : undefined;
}
