/** Small record helpers for the journal companion, shared by views and the companion runs. */
import type { ExtensionCompanion } from "@/lib/extensions/manifest";
import type { RecordData } from "@/lib/extensions/records";
import type { ExtensionContext } from "./runtime";

export const isAlbaEntry = (companion: ExtensionCompanion, data: RecordData) => data[companion.fields.author] === "alba";
export const isPendingAlba = (companion: ExtensionCompanion, data: RecordData) => isAlbaEntry(companion, data) && data[companion.fields.status] === "proposed";
/** Mentions of some entries. */
export async function mentionsOf(context: ExtensionContext, entryIds: string[], from?: string, to?: string) {
  const companion = context.manifest.companion;
  if (!companion) return [];
  if (!entryIds.length) return [];
  const wanted = new Set(entryIds);
  return (await context.records.list(companion.mentions, { from, to })).filter((m) => wanted.has(String(m.data.entry)));
}

