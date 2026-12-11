/**
 * "Sort with Alba": the user's AI reads each entry of a catch-all category (Other, Shopping) by
 * what was bought, not by shop, and proposes a better category for each. Nothing changes until
 * the user reviews the list and applies it. Only the entries' shop, item, note and amount are sent.
 */
import { createHash } from "node:crypto";
import { addDays, matchesWhere } from "@/lib/extensions/records";
import { TIP_DAYS } from "@/lib/extensions/option-tips";
import { offeredOptions } from "@/lib/extensions/options";
import type { ExtensionContext } from "./runtime";
import { ExtensionError, RECORD_READ_LIMIT } from "./store";
import type { TipsBlock } from "./option-tips";

/** Entries read in one go; enough for 90 days of a busy catch-all. */
export const SORT_LIMIT = 150;
/** A rough count for the button, so the user knows what a run costs. */
export const TOKENS_PER_ENTRY = 40;

export type SortProposal = { id: string; date: string; merchant: string; item: string; amount: number; to: string; tag?: string };
export type SortResult = { read: number; proposals: SortProposal[]; unsure: number; error?: "ai_unavailable" | "failed" };

export type SortModel = (userId: string, request: { prompt: string; schema: { name: string; schema: Record<string, unknown> }; key: string; validate: (reply: string) => boolean }) => Promise<string | "unavailable">;

const sortModel: SortModel = async (userId, request) => {
  const [{ resolveAgentInvocation }, { recordAgentUsageEvent }] = await Promise.all([import("@/lib/server/agent-invocation"), import("@/lib/server/agent-usage")]);
  let invocation;
  try { invocation = await resolveAgentInvocation(userId); } catch { return "unavailable"; }
  const answer = await invocation.run({ mode: "chat", userMessage: "Sort the entries." }, {
    backgroundPrompt: request.prompt, disableTools: true, maxInferenceAttempts: 2, timeoutMs: 90_000, reasoningEffort: "low",
    jsonSchema: request.schema, idempotencyKey: `extension-sort:${request.key}`,
    automaticInference: { source: "extension_sort", key: request.key }, validateResponse: (result) => request.validate(result.reply),
  });
  await recordAgentUsageEvent({ userId, mode: "chat", source: "email_work", response: answer }).catch(() => undefined);
  if (answer.setupRequired) return "unavailable";
  if (answer.error || !request.validate(answer.reply)) throw new Error("EXTENSION_SORT_UNREADABLE");
  return answer.reply;
};

const SCHEMA = {
  name: "expense_category_sort",
  schema: {
    type: "object", additionalProperties: false, required: ["entries"],
    properties: {
      entries: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "category", "tag"], properties: { n: { type: "integer" }, category: { type: ["string", "null"] }, tag: { type: ["string", "null"] } } } },
    },
  },
};

function parse(reply: string) {
  try {
    const value = JSON.parse(reply) as { entries?: unknown };
    return Array.isArray(value.entries) ? value.entries.filter((e): e is { n: number; category: string | null; tag?: string | null } => Boolean(e) && typeof e === "object" && typeof (e as { n?: unknown }).n === "number") : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The entries of one catch-all option over the last 90 days, newest first. */
export async function sortableEntries(context: ExtensionContext, block: TipsBlock, key: string) {
  const fallback = context.records.collection(block.collection).fields.find((f) => f.name === block.field)?.custom?.fallback;
  const from = addDays(context.today, -(TIP_DAYS - 1));
  const records = await context.records.list(block.collection, { from, to: context.today, limit: RECORD_READ_LIMIT });
  return records.filter((r) => (!block.where?.length || matchesWhere(r.data, block.where))
    && (r.data[block.field] === key || (key === fallback && !r.data[block.field]))
    && typeof r.data[block.amount] === "number" && Number(r.data[block.amount]) > 0).slice(0, SORT_LIMIT);
}

/** Ask the AI for a category per entry. Entries it can't tell from what's written stay where they are. */
export async function sortCatchAll(context: ExtensionContext, block: TipsBlock, key: string, model: SortModel = sortModel): Promise<SortResult> {
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  if (!(field.options ?? []).includes(key)) throw new ExtensionError("invalid", ["unknown category"]);
  const choices = offeredOptions(field).filter((o) => o !== key);
  const entries = await sortableEntries(context, block, key);
  if (!entries.length || !choices.length) return { read: 0, proposals: [], unsure: 0 };
  const label = (k: string) => field.optionLabels?.[k]?.en ?? k;
  const tagField = context.records.collection(block.collection).fields.find((f) => f.name === "tag" && f.vocabulary);
  const dateField = context.records.collection(block.collection).dateField!;
  const lines = entries.map((r, n) => JSON.stringify({ n, shop: str(r.data[block.text]), item: str(r.data.item), note: str(r.data.note).slice(0, 120), amount: r.data[block.amount] }));
  const prompt = [
    `These expenses are filed under "${label(key)}". For each one, pick the category that fits what was bought, from this list (key: name):`,
    ...choices.map((k) => `- ${k}: ${label(k)}`),
    field.description ? `Hints: ${field.description}` : "",
    "Decide from the item and note first; the shop alone is enough only when it sells one kind of thing (a supermarket, a pharmacy, a cinema).",
    "If you can't tell what was bought, such as a charge that only names a store selling everything (Amazon, Rakuten, a department store) with no item, return category null.",
    tagField ? `Also give a tag: one or two lower-case words for the kind of thing within the category (games, movies, books), never a shop name, or null.${tagField.used?.length ? ` Reuse one of these when it fits: ${tagField.used.join(", ")}.` : ""}` : "",
    `Return {"entries":[{"n":<number>,"category":<key or null>,"tag":<text or null>}]} with one entry per line below. Use only the category keys listed.`,
    "",
    ...lines,
  ].filter(Boolean).join("\n");
  const cacheKey = createHash("sha256").update(JSON.stringify(["sort:v1", context.manifest.id, key, choices, entries.map((r) => [r.id, r.updatedAt])])).digest("hex");
  let reply;
  try {
    reply = await model(context.records.userId, { prompt, schema: SCHEMA, key: cacheKey, validate: (r) => Boolean(parse(r)) });
  } catch {
    return { read: entries.length, proposals: [], unsure: entries.length, error: "failed" };
  }
  if (reply === "unavailable") return { read: 0, proposals: [], unsure: 0, error: "ai_unavailable" };
  const parsed = parse(reply) ?? [];
  const picked = new Map(parsed.map((e) => [e.n, e.category]));
  const tags = new Map(parsed.map((e) => [e.n, typeof e.tag === "string" ? e.tag.trim().toLowerCase().slice(0, 30) : ""]));
  const allowed = new Set(choices);
  const proposals: SortProposal[] = [];
  entries.forEach((r, n) => {
    const to = picked.get(n);
    if (typeof to === "string" && allowed.has(to)) {
      proposals.push({ id: r.id, date: String(r.data[dateField] ?? "").slice(0, 10), merchant: str(r.data[block.text]), item: str(r.data.item), amount: Number(r.data[block.amount]), to, ...(tagField && tags.get(n) ? { tag: tags.get(n) } : {}) });
    }
  });
  return { read: entries.length, proposals, unsure: entries.length - proposals.length };
}

/** Apply the changes the user kept. Each must still be an entry of `key`, going to an offered category. */
export async function applySort(context: ExtensionContext, block: TipsBlock, key: string, changes: { id: string; to: string; tag?: string }[]) {
  const tagField = context.records.collection(block.collection).fields.find((f) => f.name === "tag" && f.vocabulary);
  const field = context.records.collection(block.collection).fields.find((f) => f.name === block.field)!;
  const offered = new Set(offeredOptions(field));
  const fallback = field.custom?.fallback;
  let moved = 0;
  for (const change of changes.slice(0, SORT_LIMIT)) {
    if (!offered.has(change.to) || change.to === key) continue;
    const current = await context.records.get(block.collection, change.id);
    const now = current?.data[block.field];
    if (!current || !(now === key || (key === fallback && !now))) continue;
    // Sorted one purchase at a time, so nothing is remembered for the shop: Amazon isn't always Shopping.
    const tag = tagField && typeof change.tag === "string" && change.tag.trim() ? { [tagField.name]: change.tag.trim().slice(0, 30) } : {};
    await context.records.update(block.collection, change.id, { [block.field]: change.to, ...tag }, { learn: false });
    moved++;
  }
  return { moved };
}
