import { localTimeZone } from "./local-time-zone";
import { isAppLocale, type AppLocale } from "./preferences";
export type ManagerConversation = {
  kind?: "ordinary" | "proactive";
  id: string;
  title: string;
  titleSource: "pending" | "automatic" | "manual";
  createdAt: string;
  updatedAt: string;
  pinnedAt?: string;
  archivedAt?: string;
};

type ManagerRoutineCadence = "weekdays" | "daily" | "weekly";
type ManagerRoutineStatus = "active" | "paused";
type EmailBriefingLanguage = "default" | AppLocale;

export type EmailBriefingSettings = {
  selection?: EmailBriefingSelection;
  cadence: ManagerRoutineCadence;
  localTime: string;
  timeZone: string;
  scope: "actionable_since_last" | "all_recent";
  detail: "concise" | "detailed";
  format: "priorities_actions_waiting_fyi" | "grouped_inbox";
  language: EmailBriefingLanguage;
};

export type EmailBriefingSelection = {
  instructionText: string;
  instructionVersion: string;
  settingsSignature: string;
  categoryIds: string[];
  categoryNames: string[];
  confirmed: boolean;
};

export function briefingSettingsSignature(settings: EmailBriefingSettings) {
  return JSON.stringify([settings.scope, settings.detail, settings.format, settings.language]);
}

export function routineNeedsScopeConfirmation(routine: Pick<ManagerRoutine, "description" | "settings">) {
  const selection = routine.settings?.selection;
  return !selection?.confirmed || selection.instructionText !== routine.description.trim()
    || selection.settingsSignature !== briefingSettingsSignature(routine.settings);
}

export type ManagerRoutine = {
  id: string;
  kind: "email_briefing";
  title: string;
  description: string;
  status: ManagerRoutineStatus;
  deletedAt?: string;
  settings: EmailBriefingSettings;
  conversationId?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastRunStatus?: "succeeded" | "failed";
  lastError?: string;
  createdAt: string;
  updatedAt: string;
};

export type ManagerRoutineRun = {
  id: string;
  routineId: string;
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  completedAt?: string;
  reportId?: string;
  error?: string;
};

export const defaultEmailBriefingSettings: EmailBriefingSettings = {
  cadence: "weekdays",
  localTime: "08:30",
  timeZone: localTimeZone(),
  scope: "actionable_since_last",
  detail: "concise",
  format: "priorities_actions_waiting_fyi",
  language: "default"
};

export function normalizeEmailBriefingSettings(value: unknown): EmailBriefingSettings {
  const candidate = value && typeof value === "object" ? value as Partial<EmailBriefingSettings> : {};
  const localTime = typeof candidate.localTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(candidate.localTime)
    ? candidate.localTime
    : defaultEmailBriefingSettings.localTime;
  const timeZone = isTimeZone(candidate.timeZone) ? candidate.timeZone : defaultEmailBriefingSettings.timeZone;
  return {
    ...(validSelection(candidate.selection) ? { selection: candidate.selection } : {}),
    cadence: candidate.cadence === "daily" || candidate.cadence === "weekly" || candidate.cadence === "weekdays"
      ? candidate.cadence
      : defaultEmailBriefingSettings.cadence,
    localTime,
    timeZone,
    scope: candidate.scope === "all_recent" ? "all_recent" : "actionable_since_last",
    detail: candidate.detail === "detailed" ? "detailed" : "concise",
    format: candidate.format === "grouped_inbox" ? "grouped_inbox" : "priorities_actions_waiting_fyi",
    language: isAppLocale(candidate.language) ? candidate.language : "default"
  };
}

function validSelection(value: unknown): value is EmailBriefingSelection {
  if (!value || typeof value !== "object") return false;
  const selection = value as EmailBriefingSelection;
  return typeof selection.instructionText === "string" && typeof selection.instructionVersion === "string"
    && typeof selection.settingsSignature === "string" && typeof selection.confirmed === "boolean"
    && Array.isArray(selection.categoryIds) && selection.categoryIds.every(id => typeof id === "string")
    && Array.isArray(selection.categoryNames) && selection.categoryNames.every(name => typeof name === "string");
}

export function nextRoutineRunAt(settings: EmailBriefingSettings, from = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: settings.timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const [targetHour, targetMinute] = settings.localTime.split(":").map(Number);
  const start = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  for (let minute = 0; minute < 8 * 24 * 60; minute += 1) {
    const candidate = new Date(start + minute * 60_000);
    const parts = Object.fromEntries(formatter.formatToParts(candidate).map((part) => [part.type, part.value]));
    const hour = Number(parts.hour);
    const minuteValue = Number(parts.minute);
    const weekday = parts.weekday;
    const allowedDay = settings.cadence === "daily"
      || (settings.cadence === "weekdays" && weekday !== "Sat" && weekday !== "Sun")
      || (settings.cadence === "weekly" && weekday === "Mon");
    if (allowedDay && hour === targetHour && minuteValue === targetMinute) {
      return candidate.toISOString();
    }
  }
  throw new Error("Could not calculate the next routine run.");
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

/** Open a saved report directly, including paused/deleted schedules with history. */
export function preferredManagerBriefing(routines: ManagerRoutine[], selectedId?: string): ManagerRoutine | undefined {
  const remembered = routines.find(routine => routine.id === selectedId);
  if (remembered) return remembered;
  const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
  return [...routines].sort((a, b) => timestamp(b.lastRunAt) - timestamp(a.lastRunAt)
    || Number(Boolean(a.deletedAt)) - Number(Boolean(b.deletedAt))
    || timestamp(b.createdAt) - timestamp(a.createdAt))[0];
}
