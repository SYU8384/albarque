import { isBookedTravelTitle, sameBookedTravelOccurrence } from "./booked-travel-occurrence";
import { calendarTitle } from "./updates-calendar-revision";
import { resolveCalendarSchemeEvent, type SavedCalendarScheme } from "./calendar-scheme";
import { DEFAULT_GOOGLE_EVENT_COLORS, type GoogleCalendarColorOption } from "./google-calendar-colors";

export type AnalysisOccurrence = {
  id: string; version: string; title: string; startsAt: string; endsAt?: string; allDay: boolean;
  location: string; notes: string; displayColor?: string; displayColorName?: string; privateLabelId?: string; colorId?: string; manualColor?: boolean; reminders?: unknown;
  sourceLink?: string; htmlLink?: string; eventType?: string; seriesId?: string; originalStart?: string;
  organizer?: string; declined?: boolean; transparent?: boolean; tentative?: boolean;
  mirrorOf?: string; externalId?: string; externalVersion?: string; etag?: string; canEdit?: boolean; canEditColor?: boolean; canDelete?: boolean;
};
export type CalendarComparison = {
  kind?: "color";
  key: string; events: AnalysisOccurrence[]; retainedId: string;
  fields: Array<{ field: "time" | "location" | "notes" | "color" | "reminders"; values: Array<{ id: string; value: string }>; uncertain?: boolean }>;
  preserveNotes: string; warnings: string[]; suggestedCategory?: string; suggestedColorId?: string;
  schemeVersion: string | null; manualColor: boolean;
  matchedKeyword?: string;
  suggestedColor?: string; suggestedColorName?: string; suggestedGoogleLabelId?: string;
};

/** Compare stored colors, never the scheme-colored UI projection. */
export function compareCalendarColors(events: AnalysisOccurrence[], saved: SavedCalendarScheme, palette: GoogleCalendarColorOption[] = DEFAULT_GOOGLE_EVENT_COLORS, includeDefault = false): CalendarComparison[] {
  if (saved.scheme.mode !== "keywords" || saved.source === "default" && !includeDefault) return [];
  return events.flatMap(event => {
    if (event.declined || event.seriesId || event.mirrorOf ||
        event.id.startsWith("google:") && events.some(local => !local.id.startsWith("google:") && local.externalId === event.id.slice(7))) return [];
    if (event.eventType === "fromGmail" && (event.colorId || event.privateLabelId)) return [];
    const match = resolveCalendarSchemeEvent({ id: event.id, title: event.title }, saved.scheme);
    const category = match.category;
    if (!category) return [];
    const uncoloredBooking = event.eventType === "fromGmail" && isBookedTravelTitle(event.title);
    const current = palette.find(color => color.id === event.colorId);
    const expected = palette.find(color => color.id === category.colorId);
    // Uncolored local items already follow the scheme automatically. Unknown provider defaults are not evidence of a mismatch.
    if (!expected || (!uncoloredBooking && !current && !event.displayColor)) return [];
    if (event.colorId === category.colorId && !event.privateLabelId) return [];
    const displayed = (event.displayColor ?? current?.background)?.toLowerCase();
    if (!uncoloredBooking && displayed === expected.background.toLowerCase()) return [];
    // Google can render a built-in color with its modern swatch while the API
    // palette exposes the legacy swatch for the same color ID.
    const modern = DEFAULT_GOOGLE_EVENT_COLORS.find(color => color.id === expected.id);
    if (!uncoloredBooking && event.displayColor && (event.id.startsWith("google:") || event.externalId) &&
        displayed === modern?.background.toLowerCase() &&
        !palette.some(color => color.id !== expected.id && color.background.toLowerCase() === displayed)) return [];
    return [{ kind: "color" as const, key: "color:" + event.id, events: [event], retainedId: event.id,
      fields: [{ field: "color" as const, values: [{ id: event.id, value: event.displayColorName ?? (event.displayColor && event.displayColor.toLowerCase() !== current?.background.toLowerCase() ? event.displayColor : current?.name) ?? event.displayColor ?? "Calendar default" }] }],
      preserveNotes: event.notes, warnings: [], suggestedCategory: category.name, suggestedColorId: category.colorId,
      matchedKeyword: match.keyword, suggestedColor: expected.background, suggestedColorName: expected.name,
      schemeVersion: saved.version ?? saved.legacyVersion, manualColor: Boolean(event.manualColor) }];
  });
}
const normalized = (value: string) => calendarTitle(value).replace(/\b(?:concert|live|performance|show)\b/gu, "").replace(/\s+/g, " ").trim();
const venue = (value: string) => calendarTitle(value).replace(/\b(?:koto|tokyo|japan)\b/gu, "").trim();
export const estimatedCalendarEnd = (notes: string) => /estimat|typically|tentative end|approximately|仮.*終了|終了.*仮|推定|暂定|预计|預計/i.test(notes);
function localDate(event: AnalysisOccurrence, zone: string) {
  if (event.allDay) return event.startsAt.slice(0, 10);
  if (!/(?:Z|[+-]\d\d:\d\d)$/.test(event.startsAt)) return "";
  const at = new Date(event.startsAt);
  if (!Number.isFinite(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {timeZone: zone, year:"numeric",month:"2-digit",day:"2-digit"}).format(at);
}
export function sameCalendarRepresentation(a: AnalysisOccurrence, b: AnalysisOccurrence, zone: string) {
  if (a.id === b.id || a.mirrorOf === b.id || b.mirrorOf === a.id ||
      a.externalId && b.id === "google:" + a.externalId || b.externalId && a.id === "google:" + b.externalId) return false;
  if (a.declined || b.declined || a.seriesId || b.seriesId) return false;
  if ((a.eventType === "fromGmail" || b.eventType === "fromGmail") && sameBookedTravelOccurrence(a, b, zone)) return true;
  if (localDate(a, zone) !== localDate(b, zone) || !localDate(a, zone)) return false;
  const left = normalized(a.title), right = normalized(b.title);
  const short = left.length < right.length ? left : right, long = left.length < right.length ? right : left;
  const named = short.split(" ").filter(Boolean).length >= 2 && (" " + long + " ").includes(" " + short + " ");
  const av = venue(a.location), bv = venue(b.location);
  const sameVenue = Boolean(av && bv && (av === bv || av.length >= 8 && bv.length >= 8 && (av.includes(bv) || bv.includes(av))));
  if (av && bv && !sameVenue) return false;
  const sameTime = !a.allDay && !b.allDay && Date.parse(a.startsAt) === Date.parse(b.startsAt);
  // A date-only booking can complement a timed event; two distinct timed performances cannot.
  const sameDateRange = a.allDay && b.allDay && sameVenue &&
    /^\d{4}-\d{2}-\d{2}$/.test(a.endsAt ?? "") && a.endsAt === b.endsAt &&
    a.endsAt! > a.startsAt;
  if (!sameTime && !sameDateRange && !(a.allDay !== b.allDay && sameVenue)) return false;
  if (a.organizer && b.organizer && a.organizer.toLowerCase() !== b.organizer.toLowerCase()) return false;
  if (/\b(?:doors?|soundcheck|afterparty|parking|hotel|flight|train)\b|開場|停车|駐車/iu.test(a.title + " " + b.title)) return false;
  return (left === right && Boolean(left) && sameTime) || named && sameVenue;
}
export function compareCalendarEvents(events: AnalysisOccurrence[], zone: string, saved: SavedCalendarScheme): CalendarComparison[] {
  const result: CalendarComparison[] = [], used = new Set<string>();
  for (const event of [...events].sort((a,b)=>a.id.localeCompare(b.id))) {
    if (used.has(event.id)) continue;
    // Complete-link groups prevent A~B~C from swallowing two distinct performances.
    const group = [event];
    for (const other of events) if (!used.has(other.id) && group.every(member => sameCalendarRepresentation(member, other, zone))) group.push(other);
    if (group.length < 2) continue;
    group.forEach(item=>used.add(item.id));
    const score = (item: AnalysisOccurrence) => Number(!item.allDay)*10 + Number(!item.id.startsWith("google:"))*4 +
      Number(Boolean(item.notes.trim()))*2 + Number(Boolean(item.location)) + Number(Boolean(item.manualColor));
    group.sort((a,b)=>score(b)-score(a)||a.id.localeCompare(b.id));
    const retained = group[0];
    const warnings: string[] = [];
    if (group.some(item=>estimatedCalendarEnd(item.notes))) warnings.push("estimated_end");
    if (group.some(item=>item.reminders !== undefined) && new Set(group.map(item=>JSON.stringify(item.reminders))).size>1) warnings.push("different_reminders");
    if (group.some(item=>item.allDay)) warnings.push("date_only_copy");
    const category = resolveCalendarSchemeEvent({id:retained.id,title:retained.title},saved.scheme).category;
    const notes = [...new Set(group.map(item=>item.notes.trim()).filter(Boolean))].filter((note,_index,all)=>!all.some(other=>other!==note&&other.includes(note)));
    const links = [...new Set(group.flatMap(item=>item.sourceLink ? [item.sourceLink] : []))];
    const preserveNotes = [...notes,...links.filter(link=>!notes.some(note=>note.includes(link)))].join("\n\n");
    const values = {
      time: (item: AnalysisOccurrence) => [item.startsAt,item.endsAt ?? "",item.allDay?"date-only":""].filter(Boolean).join(" — "),
      location: (item: AnalysisOccurrence) => item.location,
      notes: (item: AnalysisOccurrence) => item.notes,
      color: (item: AnalysisOccurrence) => item.displayColorName ?? item.colorId ?? "",
      reminders: (item: AnalysisOccurrence) => item.reminders === undefined ? "" : JSON.stringify(item.reminders),
    };
    result.push({key:"duplicate:"+group.map(item=>item.id).sort().join("|"),events:group,retainedId:retained.id,
      fields:(Object.keys(values) as Array<keyof typeof values>).map(field=>({field,values:group.map(item=>({id:item.id,value:values[field](item)})),
        ...(field==="time"&&warnings.includes("estimated_end")?{uncertain:true}:{})})),
      preserveNotes,warnings,suggestedCategory:category?.name,suggestedColorId:category?.colorId,
      schemeVersion:saved.version ?? saved.legacyVersion,manualColor:Boolean(retained.manualColor)});
  }
  return result;
}
export function occurrenceFromDocument(id: string, version: string, d: Record<string, unknown>): AnalysisOccurrence {
  return {id,version,title:String(d.title??""),startsAt:String(d.starts_at??""),endsAt:typeof d.ends_at==="string"?d.ends_at:undefined,
    allDay:d.all_day===true,location:String(d.location??""),notes:String(d.notes??d.description??""),
    colorId:typeof d.color_id==="string"?d.color_id:undefined,manualColor:!id.startsWith("google:")&&Boolean(d.color_id),
    reminders:d.reminders ?? (d.reminder_minutes!==undefined?{minutes:d.reminder_minutes}:undefined),
    sourceLink:typeof d.source_link==="string"?d.source_link:undefined,htmlLink:typeof d.html_link==="string"?d.html_link:undefined,
    eventType:typeof d.event_type==="string"?d.event_type:undefined,seriesId:typeof d.series_id==="string"?d.series_id:undefined,
    organizer:typeof d.organizer==="string"?d.organizer:undefined,declined:d.response_status==="declined",
    transparent:d.transparency==="transparent",tentative:d.status==="tentative"||["tentative","needsAction"].includes(String(d.response_status)),
    externalId:typeof d.external_event_id==="string"?d.external_event_id:undefined,etag:typeof d.etag==="string"?d.etag:undefined,
    canEdit:d.can_edit===true,canDelete:d.can_delete===true};
}
