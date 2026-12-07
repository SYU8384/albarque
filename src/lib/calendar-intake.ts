import type { WorkspaceCalendarItemDraft } from "./types";

export const CALENDAR_INTAKE_MAX_IMAGES = 3;
export const CALENDAR_INTAKE_IMAGE_BYTES = 900_000;
export type CalendarIntakeMessage = { role: "user" | "assistant"; content: string };
export type CalendarIntakeImage = { name: string; dataUrl: string };
export type CalendarIntakeDraft = {
  title: string; startsAt: string | null; endsAt: string | null; allDay: boolean;
  location: string; notes: string; categoryId: string | null; reminderMinutes?: number;
};
export type CalendarIntakeResult = { reply: string; drafts: CalendarIntakeDraft[]; awaitingConfirmation?: boolean };
export type CalendarIntakeRequest = {
  messages: CalendarIntakeMessage[]; images: CalendarIntakeImage[];
  drafts: CalendarIntakeDraft[]; timeZone: string; locale: string;
  documents?: Array<{ name: string; contentType: string; dataUrl: string }>;
  review?: boolean;
};

function text(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max) throw new Error("Invalid calendar draft.");
  return value.trim();
}
function date(value: unknown, allDay: boolean): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new Error("Invalid event date.");
  const pattern = allDay ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  const day = value.slice(0, 10);
  if (!pattern.test(value) || !Number.isFinite(Date.parse(value)) || new Date(day).toISOString().slice(0, 10) !== day) throw new Error("Invalid event date.");
  return allDay ? value : new Date(value).toISOString();
}
export function parseCalendarIntakeResult(value: unknown): CalendarIntakeResult {
  if (!value || typeof value !== "object") throw new Error("Invalid calendar response.");
  const record = value as Record<string, unknown>;
  const reply = text(record.reply, 4000);
  if (!reply || !Array.isArray(record.drafts) || record.drafts.length > 12) throw new Error("Invalid calendar response.");
  const drafts = record.drafts.map((input): CalendarIntakeDraft => {
    if (!input || typeof input !== "object") throw new Error("Invalid calendar draft.");
    const item = input as Record<string, unknown>;
    if (typeof item.allDay !== "boolean") throw new Error("Invalid event duration.");
    if (item.reminderMinutes !== undefined && (!Number.isInteger(item.reminderMinutes) || Number(item.reminderMinutes) < 0 || Number(item.reminderMinutes) > 40320)) throw new Error("Invalid reminder.");
    const startsAt = date(item.startsAt, item.allDay), endsAt = date(item.endsAt, item.allDay);
    if (startsAt && endsAt && (item.allDay ? endsAt < startsAt : Date.parse(endsAt) <= Date.parse(startsAt))) throw new Error("Event ends before it starts.");
    return { title: text(item.title, 300), startsAt, endsAt, allDay: item.allDay, location: text(item.location, 500), notes: text(item.notes, 3000), categoryId: item.categoryId === null ? null : text(item.categoryId, 64), ...(item.reminderMinutes !== undefined ? { reminderMinutes: Number(item.reminderMinutes) } : {}) };
  });
  if (record.awaitingConfirmation !== undefined && typeof record.awaitingConfirmation !== "boolean") throw new Error("Invalid confirmation state.");
  return { reply, drafts, ...(typeof record.awaitingConfirmation === "boolean" ? { awaitingConfirmation: record.awaitingConfirmation } : {}) };
}
export function calendarDraftReady(draft: CalendarIntakeDraft) {
  return Boolean(draft.title.trim() && draft.startsAt && draft.endsAt);
}
/** A type-derived color is saved with the event; explicit user color choices win. */
export function calendarDraftItem(draft: CalendarIntakeDraft, colorId: string): WorkspaceCalendarItemDraft {
  if (!calendarDraftReady(draft)) throw new Error("Complete the event title, date and time first.");
  return { title: draft.title, kind: "other", startsAt: draft.allDay ? draft.startsAt + "T12:00:00.000Z" : draft.startsAt!, endsAt: draft.allDay ? draft.endsAt + "T12:00:00.000Z" : draft.endsAt!, allDay: draft.allDay, location: draft.location || undefined, notes: draft.notes || undefined, colorId, ...(draft.reminderMinutes !== undefined ? { reminderMinutes: draft.reminderMinutes } : {}) };
}
