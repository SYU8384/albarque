import { EXPENSE_BOOK } from "@/lib/extensions/bills";
import type { ExtensionField, ExtensionTool } from "@/lib/extensions/manifest";
import type { RecordData } from "@/lib/extensions/records";
import { billMailFields, billMailInstruction, billMailSince, billsQuery, isBillsQuery, maintainBills, saveMailBill } from "./bills";
import type { ExtensionContext } from "./runtime";
import { maintainLimitAlerts } from "./limit-alerts";

/**
 * Extra items the mail model returns next to an extension's records, such as
 * Expense book's recurring bills. Each item carries a verbatim `quote`, and the
 * mail matcher saves only items whose quote appears in the (redacted) email.
 */
export type MailExtra = {
  /** JSON property the model fills. */
  key: string;
  fields: ExtensionField[];
  maxItems: number;
  instruction: string;
  /** New mail received from this time on is read for extras; null when the user turned it off. */
  since(context: ExtensionContext): Promise<string | null>;
  save(context: ExtensionContext, item: RecordData, evidence: Record<string, unknown>): Promise<void>;
};

/**
 * Behaviour an Official extension adds beyond its declarative manifest. The
 * shared engine (runtime, mail matcher, background drain) calls these by
 * extension id and never checks an id itself. Record rules live in
 * src/lib/extensions/record-rules.ts.
 */
export type ExtensionHooks = {
  /** Answers a query tool instead of the generic record listing; undefined means "not mine". */
  query?(context: ExtensionContext, tool: ExtensionTool): Promise<unknown> | undefined;
  mail?: MailExtra;
  /** Runs on every background extension tick while the extension is ready. */
  tick?(context: ExtensionContext, signal?: AbortSignal): Promise<void>;
};

const hooks: Record<string, ExtensionHooks> = {
  [EXPENSE_BOOK]: {
    query: (context, tool) => (isBillsQuery(tool) ? billsQuery(context) : undefined),
    mail: { key: "bills", fields: billMailFields, maxItems: 12, instruction: billMailInstruction, since: billMailSince, save: saveMailBill },
    tick: async (context, signal) => {
      await maintainBills(context, signal);
      if (!signal?.aborted) await maintainLimitAlerts(context);
    },
  },
};

export function extensionHooks(extensionId: string): ExtensionHooks | undefined {
  return Object.hasOwn(hooks, extensionId) ? hooks[extensionId] : undefined;
}
