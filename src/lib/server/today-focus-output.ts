import { parseTodayFocus, type TodayContext } from "@/lib/today-context";
import type { ModelStopReason } from "./model-call";

/** Keep long presentation keys and record IDs out of the model's reference vocabulary. */
export function todayFocusContract(context: TodayContext) {
  const sources = context.sources.map(({ id: _id, ...source }, index) => ({ ...source, key: `s${index}` }));
  const list = (email: boolean) => {
    const keys = sources.filter(source => (source.kind === "email") === email).map(source => source.key);
    return { type: "array", maxItems: email ? keys.length : Math.min(5, keys.length), items: {
      type: "object", additionalProperties: false, required: ["key", "reason"], properties: {
        key: { type: "string", ...(keys.length ? { enum: keys } : {}) },
        reason: { type: "string", minLength: 1, maxLength: 400 },
      },
    } };
  };
  return {
    context: { ...context, sources },
    jsonSchema: { name: "today_focus", schema: { type: "object", additionalProperties: false,
      required: ["work", "mail"], properties: { work: list(false), mail: list(true) } } },
    parse(text: string, stopReason?: ModelStopReason) {
      if (stopReason && stopReason !== "end") return { value: null, failure: "truncated" };
      let value;
      try { value = JSON.parse(text); } catch { return { value: null, failure: "invalid_json" }; }
      const parsed = parseTodayFocus(value, sources);
      if (!parsed) {
        let failure = "invalid_shape";
        const seen = new Set<string>();
        for (const card of ["work", "mail"] as const) {
          if (!Array.isArray(value?.[card])) break;
          for (const row of value[card]) {
            const source = sources.find(source => source.key === row?.key);
            if (!source) { failure = "unknown_reference"; break; }
            if ((source.kind === "email") !== (card === "mail")) { failure = "wrong_section"; break; }
            if (seen.has(row.key)) { failure = "duplicate_reference"; break; }
            seen.add(row.key);
            if (typeof row.reason !== "string" || !row.reason.trim() || row.reason.length > 400) { failure = "invalid_reason"; break; }
          }
          if (failure !== "invalid_shape") break;
        }
        return { value: null, failure };
      }
      const restore = (row: { key: string; reason: string }) => ({ ...row, key: context.sources[sources.findIndex(source => source.key === row.key)].key });
      return { value: { work: parsed.work.map(restore), mail: parsed.mail.map(restore) }, failure: undefined };
    },
  };
}
