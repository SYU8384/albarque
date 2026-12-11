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

/** Fields added after 0.1.7, per Expense book collection. */
const NEWER_FIELDS: Record<string, string[]> = {
  expenses: ["bill_id", "kind", "paid", "owed", "settled"],
  settings: ["limit_alerts"],
  category_rules: ["field"],
};

const rules: Record<string, RecordRules> = {
  [EXPENSE_BOOK]: {
    // Older versions reject an edit to a record that holds a field they don't know, so empty
    // newer fields (an unlinked payment's bill_id, an entry that isn't income or shared) are
    // left out and the record stays editable after a downgrade.
    prepare: (collection, data) => {
      const newer = NEWER_FIELDS[collection];
      if (!newer?.some((f) => f in data && data[f] == null)) return data;
      return Object.fromEntries(Object.entries(data).filter(([k, v]) => !(newer.includes(k) && v == null)));
    },
    check: billProblems,
    async checkPatch(collection, current, patch, get) {
      if (collection !== "expenses") return [];
      // Check the payment as it will be saved: a new link, or an amount change on a linked payment.
      const next = { ...current, ...patch };
      if (typeof patch.bill_id !== "string") {
        // An amount edit on a linked payment (whose bill may have ended since) only has to stay a
        // payment. A split payment counts by what was paid in total, even with a share of 0.
        const total = typeof next.paid === "number" ? next.paid : Number(next.amount);
        // Reclassifying a linked payment as income or a transfer would leave a link nothing reads.
        if (next.bill_id && "kind" in patch && (next.kind === "income" || next.kind === "transfer")) return ["Unlink the bill payment before marking it as income or a transfer."];
        return current.bill_id && ("amount" in patch || "paid" in patch) && !(total > 0) ? ["A linked payment must stay positive."] : [];
      }
      const problem = paymentLinkProblem(next, current.bill_id, await get("bills", patch.bill_id));
      return problem ? [problem] : [];
    },
  },
};

export function recordRules(extensionId: string): RecordRules | undefined {
  return Object.hasOwn(rules, extensionId) ? rules[extensionId] : undefined;
}
