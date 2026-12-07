import { localInstant } from "./updates-schedule";

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthName = "(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?";
const dayNumber = "(\\d{1,2})(?:st|nd|rd|th)?";
const yearSuffix = "(?:,?\\s+(20\\d{2}))?\\b";

export type CalendarNotice = { subject: string; text: string; receivedAt?: string; timeZone: string };

export function calendarNoticeDays(notice: CalendarNotice, now: number) {
  const { subject, receivedAt, timeZone } = notice;
  const text = (subject + "\n" + notice.text).normalize("NFKC");
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = format.format(now);
  const received = Date.parse(receivedAt ?? "");
  const sourceDate = Number.isFinite(received) && !/^(?:fw|fwd|\u8ee2\u9001|\u8f6c\u53d1|\u8f49\u767c)\s*[:\uff1a]/i.test(subject)
    ? format.format(received) : undefined;
  const dates = new Set<string>();
  function add(year: string | undefined, month: string | number, day: string) {
    const monthNumber = Number(month);
    const resolvedYear = year ?? (sourceDate && String(Number(sourceDate.slice(0, 4)) +
      Number(sourceDate.slice(5, 7) === "12" && monthNumber === 1)));
    if (!resolvedYear) return;
    const date = resolvedYear + "-" + String(monthNumber).padStart(2, "0") + "-" + day.padStart(2, "0");
    const midnight = Date.parse(date + "T00:00:00Z");
    if (date >= today && Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === date) dates.add(date);
  }
  for (const [, year, month, day] of text.matchAll(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/g)) add(year, month, day);
  for (const [, year, month, day] of text.matchAll(/(?<!\d)(?:(20\d{2})\u5e74\s*)?(\d{1,2})\u6708\s*(\d{1,2})\u65e5/g)) add(year, month, day);
  const namedMonth = (value: string) => months.indexOf(value.slice(0, 3).toLowerCase()) + 1;
  for (const [, month, day, year] of text.matchAll(new RegExp("\\b" + monthName + "\\s+" + dayNumber + yearSuffix, "gi"))) add(year, namedMonth(month), day);
  for (const [, day, month, year] of text.matchAll(new RegExp("\\b" + dayNumber + "\\s+" + monthName + yearSuffix, "gi"))) add(year, namedMonth(month), day);

  return [...dates].slice(0, 8).sort().flatMap(date => {
    const tomorrow = new Date(Date.parse(date + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
    const from = localInstant(date, "00:00", timeZone);
    const through = localInstant(tomorrow, "00:00", timeZone);
    return from && through ? [{ date, from, through }] : [];
  });
}
