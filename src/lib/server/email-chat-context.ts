import { localizedCopy, type AppLocale } from "@/lib/preferences";
import { stripEmailHtml } from "@/lib/email-card-preview";
import type { EmailChatContext, EmailLabelSummary } from "@/lib/types";
import {
  GmailSyncBusyError,
  GmailSyncReauthRequiredError,
  syncGmailInboundForUser
} from "./gmail-inbound";
import { listEmailLabels } from "./email-triage-label-store";
import { createSupabaseAdmin } from "./supabase-admin";

const RECENT_WINDOW_DAYS = 7;
const MAX_MESSAGES = 12;
const MAX_MESSAGE_BODY_CHARS = 3_500;
const MAX_TOTAL_BODY_CHARS = 24_000;
const GMAIL_REFRESH_INTERVAL_MS = 60_000;

type EmailConnectorRow = {
  provider: "gmail" | "outlook";
  status: string;
  auth_method?: string | null;
  gmail_last_sync_at?: string | null;
};

type ConnectorPermissionRow = {
  kind: string;
  enabled_permissions?: unknown;
};

type EmailChatMessageRow = {
  id: string;
  sender: string | null;
  subject: string | null;
  text_body: string | null;
  html_body: string | null;
  received_at: string;
  triage_summary: string | null;
  triage_suggested_action: string | null;
};

type EmailMessageLabelRow = {
  message_id: string;
  label_id: string;
};

export type EmailChatWindow = {
  startsAt: string;
  endsAt?: string;
  label: string;
};

type EmailChatLocale = AppLocale;
type CalendarDate = { year: number; month: number; day: number };
type CalendarRange = { start: CalendarDate; end: CalendarDate };

type EmailChatDateExpressions = {
  range?: (message: string) => CalendarRange | undefined;
  singleDate?: (message: string) => CalendarDate | undefined;
  today: RegExp;
  yesterday: RegExp;
  thisWeek: RegExp;
  lastWeek: RegExp;
  lastDays?: RegExp;
  parseLastDays?: (match: RegExpExecArray) => number | undefined;
};

type EmailChatLanguageRules = {
  emailTerms: readonly RegExp[];
  readIntentTerms: readonly RegExp[];
  dates: EmailChatDateExpressions;
};

const EMAIL_CHAT_LANGUAGE_RULES = {
  en: {
    emailTerms: [/\b(?:email|emails|inbox|mail)\b/i],
    readIntentTerms: [/\b(?:summari[sz]e|summary|digest|recap|catch\s+up|recent|latest|new|read|see|access|what|which|tell)\b/i],
    dates: {
      range: resolveEnglishDateRange,
      singleDate: resolveEnglishSingleDate,
      today: /\btoday\b/i,
      yesterday: /\byesterday\b/i,
      thisWeek: /\bthis\s+week\b/i,
      lastWeek: /\blast\s+week\b/i,
      lastDays: /\blast\s+(\d{1,2})\s+days?\b/i,
      parseLastDays: (match) => Number(match[1])
    }
  },
  "zh-CN": {
    emailTerms: [/(?:邮件|电子邮件|电邮|邮箱|收件箱)/u],
    readIntentTerms: [/(?:总结|汇总|概述|摘要|整理|归纳|回顾|查看|看看|读取|读一下|阅读|告诉我|有哪些|最近|最新|新邮件)/u],
    dates: {
      range: resolveChineseDateRange,
      singleDate: resolveChineseSingleDate,
      today: /今天/u,
      yesterday: /昨天/u,
      thisWeek: /(?:本周|这周|本星期|这星期)/u,
      lastWeek: /(?:上周|上星期)/u,
      lastDays: /(?:最近|近)\s*([0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?:天|日)/u,
      parseLastDays: (match) => parseChineseDayCount(match[1])
    }
  },
  ja: {
    emailTerms: [/メール|受信トレイ/u],
    readIntentTerms: [/要約|まとめ|確認|見せ|読ん|教え|最近|最新|新着|届いた|何件/u],
    dates: {
      range: resolveChineseDateRange,
      singleDate: resolveChineseSingleDate,
      today: /今日|本日/u,
      yesterday: /昨日/u,
      thisWeek: /今週/u,
      lastWeek: /先週/u,
      lastDays: /(?:直近|過去|最近)\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*日/u,
      parseLastDays: (match) => parseChineseDayCount(match[1])
    }
  }
} satisfies Record<EmailChatLocale, EmailChatLanguageRules>;

export function isEmailChatRequest(userMessage: string) {
  const message = userMessage.trim();
  const rules = Object.values(EMAIL_CHAT_LANGUAGE_RULES);
  return rules.some((rule) => rule.emailTerms.some((term) => term.test(message)))
    && rules.some((rule) => rule.readIntentTerms.some((term) => term.test(message)));
}

export async function getEmailChatContext(
  userId: string,
  userMessage: string,
  clientTimeZone?: string,
  locale?: EmailChatLocale
): Promise<EmailChatContext | undefined> {
  if (!isEmailChatRequest(userMessage)) return undefined;

  const window = resolveEmailChatWindow(userMessage, clientTimeZone, new Date(), locale);
  const supabase = createSupabaseAdmin();
  const [connectorResult, permissionsResult, labels] = await Promise.all([
    supabase
      .from("email_connectors")
      .select("provider,status,auth_method,gmail_last_sync_at")
      .eq("user_id", userId),
    supabase
      .from("connectors")
      .select("kind,enabled_permissions")
      .eq("user_id", userId)
      .in("kind", ["gmail", "outlook"]),
    listEmailLabels(userId)
  ]);
  if (connectorResult.error) throw new Error(connectorResult.error.message);
  if (permissionsResult.error) throw new Error(permissionsResult.error.message);

  const connectors = (connectorResult.data ?? []) as EmailConnectorRow[];
  const summaryEnabled = selectEmailSummaryConnectors(
    connectors,
    (permissionsResult.data ?? []) as ConnectorPermissionRow[]
  );
  const configured = connectors.filter((connector) => connector.status === "configured");
  if (configured.length === 0) {
    return unavailableContext("no_connector", window.label);
  }
  if (summaryEnabled.length === 0) {
    return unavailableContext("permission_disabled", window.label);
  }

  const category = resolveRequestedCategory(userMessage, labels);
  if (category === "unknown") {
    return unavailableContext("unknown_category", window.label);
  }

  const syncStatus = await refreshGmailIfStale(userId, summaryEnabled);
  let messageQuery = category
    ? supabase.rpc("om_inbox_category_messages", {
        p_user_id: userId,
        p_categories: [category.id]
      })
    : supabase
        .from("email_messages")
        .select("id,sender,subject,text_body,html_body,received_at,triage_summary,triage_suggested_action")
        .eq("user_id", userId);

  messageQuery = messageQuery
    .eq("direction", "incoming")
    .neq("triage_disposition", "system_hidden")
    .gte("received_at", window.startsAt);
  if (window.endsAt) {
    messageQuery = messageQuery.lt("received_at", window.endsAt);
  }
  messageQuery = messageQuery
    .order("received_at", { ascending: false })
    .limit(MAX_MESSAGES);

  const messageResult = await messageQuery;
  if (messageResult.error) throw new Error(messageResult.error.message);
  const rows = (messageResult.data ?? []) as EmailChatMessageRow[];
  if (rows.length === 0) {
    return {
      ...unavailableContext("empty", window.label),
      ...(category ? { scopeLabel: category.name } : {}),
      ...(syncStatus ? { syncStatus } : {})
    };
  }

  const messageIds = rows.map((row) => row.id);
  const { data: assignments, error: assignmentsError } = await supabase
    .from("email_message_labels")
    .select("message_id,label_id")
    .eq("user_id", userId)
    .in("message_id", messageIds);
  if (assignmentsError) throw new Error(assignmentsError.message);

  const labelsById = new Map(labels.map((label) => [label.id, label.name]));
  const categoryNamesByMessageId = new Map<string, string[]>();
  for (const assignment of (assignments ?? []) as EmailMessageLabelRow[]) {
    const labelName = labelsById.get(assignment.label_id);
    if (!labelName) continue;
    const names = categoryNamesByMessageId.get(assignment.message_id) ?? [];
    names.push(labelName);
    categoryNamesByMessageId.set(assignment.message_id, names);
  }

  let remainingBodyCharacters = MAX_TOTAL_BODY_CHARS;
  const messages = rows.map((row) => {
    const body = normalizedMessageText(row.text_body, row.html_body);
    const maximum = Math.min(MAX_MESSAGE_BODY_CHARS, remainingBodyCharacters);
    const bodyExcerpt = body.slice(0, maximum).trim();
    remainingBodyCharacters = Math.max(0, remainingBodyCharacters - bodyExcerpt.length);
    return {
      messageId: row.id,
      sender: row.sender?.trim() || "Unknown sender",
      subject: row.subject?.trim() || "(No subject)",
      receivedAt: row.received_at,
      categoryNames: categoryNamesByMessageId.get(row.id) ?? [],
      ...(row.triage_summary?.trim() ? { triageSummary: row.triage_summary.trim() } : {}),
      ...(row.triage_suggested_action?.trim() ? { suggestedAction: row.triage_suggested_action.trim() } : {}),
      bodyExcerpt,
      bodyTruncated: body.length > bodyExcerpt.length
    };
  });

  return {
    requested: true,
    status: "ready",
    windowLabel: window.label,
    ...(category ? { scopeLabel: category.name } : {}),
    ...(syncStatus ? { syncStatus } : {}),
    messageCount: messages.length,
    messages
  };
}

function unavailableContext(status: Exclude<EmailChatContext["status"], "ready">, windowLabel: string): EmailChatContext {
  return {
    requested: true,
    status,
    windowLabel,
    messageCount: 0,
    messages: []
  };
}

function hasEmailSummaryPermission(value: unknown) {
  return Array.isArray(value) && value.includes("email_summary");
}

export function selectEmailSummaryConnectors(
  connectors: readonly EmailConnectorRow[],
  permissions: readonly ConnectorPermissionRow[]
) {
  const summaryEnabledProviders = new Set(
    permissions
      .filter((connector) => hasEmailSummaryPermission(connector.enabled_permissions))
      .map((connector) => connector.kind)
  );
  return connectors.filter((connector) => connector.status === "configured" && summaryEnabledProviders.has(connector.provider));
}

export function resolveRequestedCategory(userMessage: string, labels: EmailLabelSummary[]) {
  const activeLabels = labels.filter((label) => label.status === "active");
  const normalizedMessage = normalizeForMatch(userMessage);
  const exact = activeLabels.find((label) => normalizedMessage.includes(normalizeForMatch(label.name)));
  if (exact) return exact;

  const requestedPhrase = userMessage
    .match(/\b(?:for|from|about|recent|latest|new)\s+(?:my\s+)?(.+?)\s+emails?\b/i)?.[1]?.trim();
  if (requestedPhrase && /^(?:today|yesterday|this\s+week|last\s+week|last\s+\d+\s+days?|\d{4}-\d{2}-\d{2}(?:\s+(?:to|and)\s+\d{4}-\d{2}-\d{2})?)$/i.test(requestedPhrase)) return undefined;
  return requestedPhrase && requestedPhrase.length > 1 ? "unknown" : undefined;
}

function normalizeForMatch(value: string) {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

export function resolveEmailChatWindow(
  userMessage: string,
  clientTimeZone?: string,
  now = new Date(),
  locale?: EmailChatLocale
): EmailChatWindow {
  const timeZone = resolveTimeZone(clientTimeZone);
  const today = zonedCalendarDate(now, timeZone);
  const displayLocale = resolveEmailChatLocale(locale);
  const dateRules = Object.values(EMAIL_CHAT_LANGUAGE_RULES).map((rules) => rules.dates);

  for (const dates of dateRules) {
    const range = dates.range?.(userMessage);
    if (range && formatDate(range.start) <= formatDate(range.end)) {
      return calendarWindow(range.start, range.end, timeZone, formatDateRangeLabel(range.start, range.end, displayLocale));
    }
  }

  for (const dates of dateRules) {
    const day = dates.singleDate?.(userMessage);
    if (day) return calendarWindow(day, day, timeZone, formatCalendarDateLabel(day, displayLocale));
  }

  if (dateRules.some((dates) => dates.today.test(userMessage))) {
    return calendarWindow(today, today, timeZone, localizedCopy(displayLocale, `Today (${formatDate(today)})`, `今天（${formatDate(today)}）`, `今日（${formatCalendarDateLabel(today, displayLocale)}）`));
  }
  if (dateRules.some((dates) => dates.yesterday.test(userMessage))) {
    const yesterday = addDays(today, -1);
    return calendarWindow(yesterday, yesterday, timeZone, localizedCopy(displayLocale, `Yesterday (${formatDate(yesterday)})`, `昨天（${formatDate(yesterday)}）`, `昨日（${formatCalendarDateLabel(yesterday, displayLocale)}）`));
  }

  if (dateRules.some((dates) => dates.thisWeek.test(userMessage))) {
    return calendarWindow(startOfWeek(today), today, timeZone, localizedCopy(displayLocale, "This week", "本周", "今週"));
  }
  if (dateRules.some((dates) => dates.lastWeek.test(userMessage))) {
    const thisWeek = startOfWeek(today);
    return calendarWindow(addDays(thisWeek, -7), addDays(thisWeek, -1), timeZone, localizedCopy(displayLocale, "Last week", "上周", "先週"));
  }

  for (const dates of dateRules) {
    const match = dates.lastDays?.exec(userMessage);
    const days = match && dates.parseLastDays?.(match);
    if (typeof days === "number" && days >= 1 && days <= 31) {
      return {
        startsAt: startOfDayInTimeZone(addDays(today, -(days - 1)), timeZone).toISOString(),
        label: localizedCopy(displayLocale, `Last ${days} days through ${formatDate(today)}`, `最近 ${days} 天（截至 ${formatDate(today)}）`, `直近${days}日間（${formatCalendarDateLabel(today, displayLocale)}まで）`)
      };
    }
  }

  return {
    startsAt: new Date(now.getTime() - RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    label: localizedCopy(displayLocale, `Last ${RECENT_WINDOW_DAYS} days`, `最近 ${RECENT_WINDOW_DAYS} 天`, `直近${RECENT_WINDOW_DAYS}日間`)
  };
}

function resolveEnglishDateRange(message: string): CalendarRange | undefined {
  const match = message.match(/\b(?:from|between)\s+(\d{4}-\d{2}-\d{2})\s+(?:to|and)\s+(\d{4}-\d{2}-\d{2})\b/i);
  const start = match ? parseIsoDate(match[1]) : undefined;
  const end = match ? parseIsoDate(match[2]) : undefined;
  return start && end ? { start, end } : undefined;
}

function resolveChineseDateRange(message: string): CalendarRange | undefined {
  const match = message.match(/(\d{4})年(\d{1,2})月(\d{1,2})日?\s*(?:至|到)\s*(\d{4})年(\d{1,2})月(\d{1,2})日?/u);
  if (!match) return undefined;
  const start = parseCalendarDate(match[1], match[2], match[3]);
  const end = parseCalendarDate(match[4], match[5], match[6]);
  return start && end ? { start, end } : undefined;
}

function resolveEnglishSingleDate(message: string): CalendarDate | undefined {
  const value = message.match(/\b(?:on|for)\s+(\d{4}-\d{2}-\d{2})\b/i)?.[1];
  return value ? parseIsoDate(value) : undefined;
}

function resolveChineseSingleDate(message: string): CalendarDate | undefined {
  const match = message.match(/(\d{4})年(\d{1,2})月(\d{1,2})日?/u);
  return match ? parseCalendarDate(match[1], match[2], match[3]) : undefined;
}

function parseCalendarDate(year: string, month: string, day: string): CalendarDate | undefined {
  return parseIsoDate(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`);
}

function parseChineseDayCount(value: string): number | undefined {
  if (/^\d{1,2}$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let total = 0;
  let digit = 0;
  for (const character of value) {
    if (character === "十") {
      total += (digit || 1) * 10;
      digit = 0;
      continue;
    }
    const parsed = digits[character];
    if (parsed === undefined) return undefined;
    digit = parsed;
  }
  return total + digit;
}

function resolveEmailChatLocale(locale?: EmailChatLocale): EmailChatLocale {
  return locale ?? "en";
}

function formatCalendarDateLabel(day: CalendarDate, locale: EmailChatLocale) {
  return locale !== "en" ? `${day.year}年${day.month}月${day.day}日` : formatDate(day);
}

function formatDateRangeLabel(start: CalendarDate, end: CalendarDate, locale: EmailChatLocale) {
  if (locale === "ja") return `${formatCalendarDateLabel(start, locale)}〜${formatCalendarDateLabel(end, locale)}`;
  return locale === "zh-CN"
    ? `${formatCalendarDateLabel(start, locale)}至${formatCalendarDateLabel(end, locale)}`
    : `${formatDate(start)} to ${formatDate(end)}`;
}

export function resolveTimeZone(candidate?: string) {
  if (!candidate) return "UTC";
  try {
    Intl.DateTimeFormat("en-US", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return "UTC";
  }
}

export function zonedCalendarDate(date: Date, timeZone: string): CalendarDate {
  const parts = dateTimeParts(date, timeZone);
  return { year: parts.year, month: parts.month, day: parts.day };
}

function dateTimeParts(date: Date, timeZone: string) {
  const fields = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  for (const part of parts) {
    if (part.type in fields) fields[part.type as keyof typeof fields] = Number(part.value);
  }
  return fields;
}

function parseIsoDate(value: string): CalendarDate | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const day = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const normalized = new Date(Date.UTC(day.year, day.month - 1, day.day));
  return normalized.getUTCFullYear() === day.year && normalized.getUTCMonth() === day.month - 1 && normalized.getUTCDate() === day.day
    ? day
    : undefined;
}

export function addDays(day: CalendarDate, days: number): CalendarDate {
  const value = new Date(Date.UTC(day.year, day.month - 1, day.day));
  value.setUTCDate(value.getUTCDate() + days);
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

export function startOfWeek(day: CalendarDate): CalendarDate {
  const weekday = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
  return addDays(day, weekday === 0 ? -6 : 1 - weekday);
}

function calendarWindow(start: CalendarDate, end: CalendarDate, timeZone: string, label: string): EmailChatWindow {
  const dayAfterEnd = addDays(end, 1);
  return {
    startsAt: startOfDayInTimeZone(start, timeZone).toISOString(),
    endsAt: startOfDayInTimeZone(dayAfterEnd, timeZone).toISOString(),
    label
  };
}

export function startOfDayInTimeZone(day: CalendarDate, timeZone: string) {
  const target = Date.UTC(day.year, day.month - 1, day.day);
  let candidate = target;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const parts = dateTimeParts(new Date(candidate), timeZone);
    const rendered = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    candidate += target - rendered;
  }
  return new Date(candidate);
}

function formatDate(day: CalendarDate) {
  return `${day.year}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`;
}

export function normalizedMessageText(textBody: string | null, htmlBody: string | null) {
  const text = textBody?.trim() || stripEmailHtml(htmlBody ?? "");
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function refreshGmailIfStale(userId: string, connectors: EmailConnectorRow[]): Promise<EmailChatContext["syncStatus"] | undefined> {
  const gmail = connectors.find((connector) => connector.provider === "gmail" && connector.auth_method === "oauth");
  if (!gmail) return "stored";

  const lastSyncAt = gmail.gmail_last_sync_at ? Date.parse(gmail.gmail_last_sync_at) : 0;
  if (lastSyncAt && Date.now() - lastSyncAt < GMAIL_REFRESH_INTERVAL_MS) return "fresh";

  try {
    const result = await syncGmailInboundForUser(userId, { maxMessages: MAX_MESSAGES, prioritizeIncremental: true });
    if (result.reason === "reauth_required") return "reauth_required";
    return result.reason ? "stored" : "fresh";
  } catch (error) {
    if (error instanceof GmailSyncBusyError) return "sync_in_progress";
    if (error instanceof GmailSyncReauthRequiredError) return "reauth_required";
    return "sync_failed";
  }
}
