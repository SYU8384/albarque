import { stripEmailHtml } from "./email-card-preview";
import { zonedDateTimeISO } from "./proactive-actions";

const confirmation = /^(?:your tickets? (?:for|to)\s+|(?:ticket|booking|reservation) confirmation\s*[:–-]\s*)/i;
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const dateAndTime = /(?:(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*[ ,]+)?(\d{1,2})\s+([a-z]{3,9})(?:[ ,]+(20\d{2}))?|(?:([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:[ ,]+(20\d{2}))?)|(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})日?)\s*[-–—,· ]*\s*(?:at\s+)?(\d{1,2}):([0-5]\d)(?:\s*(AM|PM))?\b/gi;
const withdrawn = /\b(?:cancelled|canceled|refunded|rescheduled)\b|中止|キャンセル|已取消/i;

export function isTicketConfirmation(subject: string) {
  return confirmation.test(subject.normalize("NFKC").trim());
}

type TicketSource = { subject: string; body: string; html?: string | null; receivedAt: string };
export type TicketCalendarSuggestion = { title: string; startsAt: string; location: string; timeZone: string };

/** A ticket receipt can establish a start and venue even when it omits the end. */
export function ticketCalendarSuggestion(source: TicketSource, timeZone: string, now = Date.now(), options: { includePast?: boolean } = {}): TicketCalendarSuggestion | undefined {
  const subject = source.subject.normalize("NFKC").trim();
  if (!isTicketConfirmation(subject)) return;
  const title = subject.replace(confirmation, "").trim();
  if (!title || title.length > 180 || withdrawn.test(subject)) return;

  // Preserve the boundaries of HTML ticket fields, including layout-only tables.
  const html = source.html ? stripEmailHtml(source.html.replace(/<\/(?:td|p|div|h[1-6])>|<br\s*\/?\s*>/gi, "\n")) : "";
  const texts = [source.body, html].map(text => text.normalize("NFKC").replace(/&nbsp;|&#160;/gi, " "));
  if (texts.some(text => withdrawn.test(text.slice(0, 800)) &&
    /(?:event|performance|booking|tickets?).{0,45}(?:was|has been|is) (?:cancelled|canceled|refunded|rescheduled)/i.test(text.slice(0, 800)))) return;

  const candidates = new Map<string, TicketCalendarSuggestion>();
  for (const text of texts) {
    for (const match of text.matchAll(dateAndTime)) {
      const [, weekday, dayFirst, monthAfter, yearAfter, monthBefore, dayAfter, yearBefore, isoYear, isoMonth, isoDay, hh, mm, period] = match;
      const month = isoMonth ? Number(isoMonth) : months.indexOf((monthAfter ?? monthBefore).slice(0, 3).toLowerCase()) + 1;
      const day = Number(isoDay ?? dayFirst ?? dayAfter);
      const received = new Date(source.receivedAt);
      if (!month || !day || !Number.isFinite(received.getTime())) continue;
      const zoneText = text.slice(match.index + match[0].length);
      const explicitZone = /^\s*(?:\(\s*)?(JST|UTC|GMT|EST|EDT|PST|PDT|CET|CEST)\b/i.exec(zoneText)?.[1]?.toUpperCase();
      if (explicitZone && !["JST", "UTC", "GMT"].includes(explicitZone)) continue;
      const zone = explicitZone === "JST" ? "Asia/Tokyo" : explicitZone ? "UTC" : timeZone;
      try {
        const localReceipt = new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric", month: "numeric" }).formatToParts(received);
        const receiptYear = Number(localReceipt.find(part => part.type === "year")?.value);
        const receiptMonth = Number(localReceipt.find(part => part.type === "month")?.value);
        const year = Number(isoYear ?? yearAfter ?? yearBefore) || receiptYear + Number(receiptMonth === 12 && month === 1);
        const hour = Number(hh);
        if (period ? hour < 1 || hour > 12 : hour > 23) continue;
        const localHour = period ? hour % 12 + (period.toUpperCase() === "PM" ? 12 : 0) : hour;
        const local = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(localHour).padStart(2, "0")}:${mm}`;
        const startsAt = zonedDateTimeISO(local, zone);
        if ((!options.includePast && Date.parse(startsAt) <= now) || Date.parse(startsAt) < received.getTime()) continue;
        if (weekday && new Intl.DateTimeFormat("en", { timeZone: zone, weekday: "short" }).format(new Date(startsAt)).toLowerCase() !== weekday.toLowerCase()) continue;

        const tail = zoneText.replace(/^\s*(?:\(\s*)?(?:JST|UTC|GMT)\b\s*\)?/i, "").trimStart();
        const line = tail.split(/[\r\n]/).map(value => value.trim()).find(Boolean) ?? "";
        const labeledVenue = /^(?:venue|location|会場|場所|地点|地點)\s*[:：]?\s*([^\n]{3,140})/i.exec(tail)?.[1];
        const location = (labeledVenue ?? (/\b(?:hall|theat(?:er|re)|arena|stadium|center|centre|auditorium|opera|club)\b|[能劇]楽堂|ホール|劇場|会館|体育館|大劇院|音乐厅/i.test(line) ? line : ""))
          .split(/\s{2,}|\s+(?:view|download|open|doors|get)\b/i)[0].trim();
        if (!location || location.length > 140 || /https?:|\b(?:tbd|tba|to be confirmed)\b/i.test(location)) continue;
        candidates.set(startsAt + "|" + location.toLowerCase(), { title, startsAt, location, timeZone: zone });
      } catch { /* Ambiguous or invalid local date. */ }
    }
  }
  return candidates.size === 1 ? candidates.values().next().value : undefined;
}
