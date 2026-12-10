import { localTimeZone } from "./local-time-zone";
import type { CanonicalMemoryEntry, Note } from "./types";

export function memoryRecallDate(now = new Date(), timeZone = localTimeZone()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

/** Prompt snapshots must apply the same source and date checks as indexed recall. */
export function isCurrentNoteMemory(entry: CanonicalMemoryEntry, notes: Note[], today = memoryRecallDate()) {
  const learned = entry.reconciliation?.noteLearning;
  if (!learned) return true;
  if (learned.expiresOn && learned.expiresOn < today) return false;
  if ((entry.revision ?? 1) !== 1) return true;
  return notes.some(note => note.id === learned.noteId && note.noteType === "user" &&
    ["working", "approved", "active"].includes(note.trustState) && note.bodyMd.includes(learned.quote));
}

/** Recency is a gentle tie-breaker. Expired facts remain available as historical evidence. */
export function memoryRecallWeight(observedAt: string, stable: boolean, expired: boolean, now = Date.now()) {
  if (expired) return 0.35;
  if (stable) return 1;
  const ageDays = Math.max(0, (now - Date.parse(observedAt)) / 86_400_000);
  return Number.isFinite(ageDays) ? 0.75 + 0.25 / (1 + ageDays / 90) : 1;
}
