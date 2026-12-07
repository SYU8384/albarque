import { calendarBlocksTime, type CalendarTimeMeaning } from "./calendar-time-meaning";
export type ReviewOccurrence = CalendarTimeMeaning & {
  id: string;
  title: string;
  startsAt: string;
  endsAt?: string;
  location?: string;
  seriesId?: string;
  organizer?: string;
  organizerSelf?: boolean;
};

export type CalendarDiscrepancy = {
  key: string;
  kind: "alternate_slot" | "overlap" | "changed" | "removed";
  current: ReviewOccurrence[];
  previous?: ReviewOccurrence;
};

const day = 86_400_000;
const start = (event: ReviewOccurrence) => Date.parse(event.startsAt);
const identity = (title: string) => title.normalize("NFKC").toLowerCase()
  .replace(/\b(?:joint|make[ -]?up|rescheduled)\b/gu, " ")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function changed(previous: ReviewOccurrence, current: ReviewOccurrence) {
  return start(previous) !== start(current) ||
    (previous.endsAt ?? "") !== (current.endsAt ?? "") ||
    (previous.location ?? "") !== (current.location ?? "");
}

/** A candidate directs a search. It does not establish that one event replaces another. */
export function calendarDiscrepancies(
  events: ReviewOccurrence[], previous: ReviewOccurrence[], from: number,
  priorChanges: CalendarDiscrepancy[] = [],
) {
  const result = new Map<string, CalendarDiscrepancy>();
  const current = events.filter(event => start(event) > from).sort((a, b) =>
    start(a) - start(b) || a.id.localeCompare(b.id));
  const byId = new Map(current.map(event => [event.id, event]));
  const priorById = new Map(previous.map(event => [event.id, event]));
  const titles = new Map<string, ReviewOccurrence[]>();
  for (const event of current) {
    const name = identity(event.title);
    if (name.split(" ").length < 2) continue;
    const group = titles.get(name) ?? [];
    group.push(event);
    titles.set(name, group);
  }
  for (const [name, events] of titles) {
    const hasAlternate = events.some((event, i) => events.some((other, j) => i !== j &&
      Math.abs(start(event) - start(other)) <= 4 * day &&
      (!event.organizer || !other.organizer || event.organizer.toLowerCase() === other.organizer.toLowerCase()) &&
      (event.title.toLowerCase() !== other.title.toLowerCase() || event.seriesId !== other.seriesId) &&
      (!event.seriesId || event.seriesId !== other.seriesId) &&
      Boolean(event.seriesId || other.seriesId ||
        events.some(repeat => repeat.id !== event.id && repeat.title === event.title) ||
        events.some(repeat => repeat.id !== other.id && repeat.title === other.title))));
    if (hasAlternate) result.set("alternate:" + name, {key: "alternate:" + name, kind: "alternate_slot", current: events.slice(0, 24)});
  }
  for (const [index, event] of current.entries()) {
    const end = Date.parse(event.endsAt ?? "");
    if (!Number.isFinite(end) || !calendarBlocksTime(event)) continue;
    for (let next = index + 1; next < current.length && start(current[next]) < end; next++) {
      const other = current[next];
      if (!(Date.parse(other.endsAt ?? "") > start(other)) || !calendarBlocksTime(other)) continue;
      if (identity(event.title) === identity(other.title) && start(event) === start(other)) continue;
      const key = "overlap:" + [event.id, other.id].sort().join(":");
      result.set(key, {key, kind: "overlap", current: [event, other]});
    }
  }
  for (const prior of priorChanges) {
    if (prior.previous) priorById.set(prior.previous.id, prior.previous);
  }
  for (const old of priorById.values()) {
    if (start(old) <= from) continue;
    const event = byId.get(old.id);
    if (event && !changed(old, event)) continue;
    const key = "change:" + old.id;
    result.set(key, {key, kind: event ? "changed" : "removed", current: event ? [event] : [], previous: old});
  }
  return [...result.values()].sort((a,b) => Number(a.kind === "overlap") - Number(b.kind === "overlap"));
}
