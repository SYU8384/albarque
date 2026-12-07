import { createSupabaseAdmin } from "./supabase-admin";
import { addDays, resolveTimeZone, startOfDayInTimeZone, startOfWeek, zonedCalendarDate } from "./email-chat-context";
import { listPrimaryCalendarOccurrences } from "./updates-calendar-context";
import { getCalendarConnectorStatus } from "./calendar-connector";

type Period = "today" | "tomorrow" | "this week";
type AgendaItem = { title: string; startsAt: string; endsAt?: string; allDay?: boolean; location?: string; readOnly?: boolean };

export function agendaPeriod(message: string): Period | undefined {
  const query = message.trim().replace(/\s+/g, " ").replace(/[?.!]$/, "").toLowerCase();
  const match = /^(?:(?:what(?:['’]s| is) (?:on )?|(?:show|list|tell me) )?my (?:schedule|agenda|calendar|events) (?:for )?|do i have (?:any |anything )?(?:events |scheduled )?)(today|tomorrow|this week)$/.exec(query);
  if (match) return match[1] as Period;
  const japanese = /^(今日|明日|今週)の予定を教えて[。？?]?$/.exec(query)?.[1];
  if (japanese) return japanese === "今日" ? "today" : japanese === "明日" ? "tomorrow" : "this week";
  const chinese = /^(?:我)?(今天|明天|本周|这周)(?:的日程|有什么安排|有什么日程|有哪些日程)[？?。]?$/.exec(query)?.[1];
  return chinese === "今天" ? "today" : chinese === "明天" ? "tomorrow" : chinese ? "this week" : undefined;
}

const dayKey = (day: ReturnType<typeof zonedCalendarDate>) =>
  new Date(Date.UTC(day.year, day.month - 1, day.day)).toISOString().slice(0, 10);

export async function readChatAgenda(userId: string, period: Period, clientTimeZone: string | undefined, language: boolean | string, now = new Date()) {
  const locale = language === true || language === "zh-CN" ? "zh-CN" : language === "ja" ? "ja" : "en";
  const zh = locale === "zh-CN";
  const ja = locale === "ja";
  const timeZone = resolveTimeZone(clientTimeZone);
  const today = zonedCalendarDate(now, timeZone);
  const start = period === "this week" ? startOfWeek(today) : period === "tomorrow" ? addDays(today, 1) : today;
  const end = addDays(start, period === "this week" ? 7 : 1);
  const from = startOfDayInTimeZone(start, timeZone).getTime();
  const to = startOfDayInTimeZone(end, timeZone).getTime();
  // Query adjacent dates too, then filter floating all-day dates in calendar-date space.
  const queryFrom = startOfDayInTimeZone(addDays(start, -2), timeZone);
  const queryTo = startOfDayInTimeZone(addDays(end, 2), timeZone);
  const db = createSupabaseAdmin({ typed: true });
  const [local, google] = await Promise.all([
    db.from("workspace_calendar_items").select("title,starts_at,ends_at,all_day,location")
      .eq("user_id", userId).lt("starts_at", queryTo.toISOString())
      .or("starts_at.gte." + queryFrom.toISOString() + ",ends_at.gte." + queryFrom.toISOString())
      .order("starts_at"),
    listPrimaryCalendarOccurrences(userId, queryFrom.getTime(), queryTo.getTime())
      .then(async events => ({ events: events ?? [], coverage: events ? "checked" : (await getCalendarConnectorStatus(userId)).reauthRequired ? "unavailable" : "not_connected" }))
      .catch(() => ({ events: [], coverage: "unavailable" })),
  ]);
  if (local.error) throw new Error("Could not load the workspace calendar.");

  const items: AgendaItem[] = [
    ...(local.data ?? []).map(row => ({
      title: row.title, startsAt: row.starts_at, endsAt: row.ends_at ?? undefined,
      allDay: row.all_day, location: row.location ?? undefined,
    })),
    ...google.events,
  ];
  const firstDay = dayKey(start);
  const afterLastDay = dayKey(end);
  const dateKey = (event: AgendaItem) => event.allDay ? event.startsAt.slice(0, 10)
    : dayKey(zonedCalendarDate(new Date(event.startsAt), timeZone));
  const matches = items.filter(event => {
    if (event.allDay) {
      const eventStart = event.startsAt.slice(0, 10);
      const eventEnd = event.endsAt?.slice(0, 10);
      return eventStart < afterLastDay && (eventStart >= firstDay || Boolean(eventEnd &&
        (event.readOnly ? eventEnd > firstDay : eventEnd >= firstDay)));
    }
    const eventStart = Date.parse(event.startsAt);
    return eventStart < to && (eventStart >= from || Date.parse(event.endsAt ?? "") > from);
  }).sort((a, b) => dateKey(a).localeCompare(dateKey(b)) || Number(Boolean(b.allDay)) - Number(Boolean(a.allDay))
    || (a.allDay ? 0 : Date.parse(a.startsAt) - Date.parse(b.startsAt)));

  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" });
  const label = zh ? { today: "今天", tomorrow: "明天", "this week": "本周" }[period]
    : ja ? { today: "今日", tomorrow: "明日", "this week": "今週" }[period]
    : { today: "Today", tomorrow: "Tomorrow", "this week": "This week" }[period];
  const escape = (value: string) => value.replace(/\s+/g, " ").replace(/[\\<>&*_[\]~\x60]/g, "\\$&");
  const lines = matches.map(event => {
    const day = date.format(new Date(dateKey(event) + "T00:00:00Z"));
    const time = event.allDay ? (zh ? "全天" : ja ? "終日" : "All day") : clock.format(new Date(event.startsAt)) +
      (event.endsAt ? "–" + clock.format(new Date(event.endsAt)) : "");
    return "- " + day + " · " + time + " · " + escape(event.title) + (event.location ? " · " + escape(event.location) : "");
  });
  const empty = zh ? "所查日历在此时间段内没有事项。" : ja ? "確認したカレンダーにこの期間の予定はありません。" : "No events in this period on the calendars checked.";
  const note = google.coverage === "unavailable"
    ? (zh ? "Google 日历暂时无法读取；以上仅包含 Albarque 日历。" : ja ? "Google カレンダーを確認できませんでした。上記は Albarque の予定のみです。" : "Google Calendar could not be checked. Only the Albarque calendar is included.")
    : google.coverage === "not_connected"
    ? (zh ? "尚未连接 Google 日历；以上仅包含 Albarque 日历。" : ja ? "Google カレンダーは未接続です。上記は Albarque の予定のみです。" : "Google Calendar is not connected. Only the Albarque calendar is included.")
    : (zh ? "已查询 Albarque 和 Google 主日历。" : ja ? "Albarque と Google のメインカレンダーを確認しました。" : "Checked Albarque and your primary Google Calendar.");
  const zone = zh ? "时区" : ja ? "タイムゾーン" : "Time zone";
  const link = zh ? "打开日历" : ja ? "カレンダーを開く" : "Open calendar";
  return "**" + label + "**\n\n" + (lines.length ? lines.join("\n") : empty)
    + "\n\n" + note + "\n\n" + zone + ": " + timeZone + " · [" + link + "](/calendar)";
}
