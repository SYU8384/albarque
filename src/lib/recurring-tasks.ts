export const recurringSourceOptions = ["web", "email", "knowledge"] as const;
export type RecurringSourceOption = typeof recurringSourceOptions[number];

// A canonical value keeps source changes part of the existing schedule revision and run snapshot.
const recurringSources = [
  "web", "email", "knowledge", "web+email", "web+knowledge", "email+knowledge", "web+email+knowledge",
] as const;
export type RecurringTaskSource = typeof recurringSources[number];

export function recurringSourceHas(source: RecurringTaskSource | undefined, option: RecurringSourceOption) {
  return (source ?? "web").split("+").includes(option);
}

export function recurringSourceValue(options: RecurringSourceOption[]) {
  return recurringSources.find(source => source === recurringSourceOptions.filter(option => options.includes(option)).join("+"));
}

export type RecurringTaskDefinition = {
  runImmediately?: boolean;
  referenceFileIds?: string[];
  source?: RecurringTaskSource;
  title: string;
  query: string;
  timeZone: string;
  localTime: string;
  weekdays: number[];
};

export type RecurringContextSource = { id: string; kind: "note" | "file" | "memory"; title: string; quote: string };
export function recurringKnowledgeHref(kind: RecurringContextSource["kind"], id: string) {
  const route = { file: "/knowledge?view=files&file=", note: "/knowledge?view=notes&note=", memory: "/knowledge?view=memory&memoryEntry=" };
  return route[kind] + encodeURIComponent(id);
}

export type RecurringTaskMatch = {
  url: string;
  title: string;
  snippet: string;
  sourceRead?: "page" | "search";
  summary?: string;
  recommendation?: string;
  contextSources?: RecurringContextSource[];
};
export type RecurringTaskRun = {
  source?: RecurringTaskSource;
  report?: string;
  id: string;
  created_at: string;
  outcome: "running" | "baseline" | "matched" | "empty" | "failed" | "cancelled";
  matches: RecurringTaskMatch[];
};
export type RecurringTask = {
  reference_file_ids?: string[];
  referenceFiles?: { id: string; title: string }[];
  source?: RecurringTaskSource;
  id: string;
  revision: number;
  title: string;
  query: string;
  time_zone: string;
  local_time: string;
  weekdays: number[];
  paused: boolean;
  next_due_at: string;
  requested_at: string | null;
  next_manual_run_at?: string;
  latest_run?: RecurringTaskRun;
  previous_runs?: RecurringTaskRun[];
};

export const maxRecurringReferenceFiles = 5;
const referenceIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function parseRecurringTaskDefinition(value: Record<string, unknown>): RecurringTaskDefinition | undefined {
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const query = typeof value.query === "string" ? value.query.trim() : "";
  const { timeZone, localTime, weekdays, referenceFileIds } = value;
  if (referenceFileIds !== undefined && (!Array.isArray(referenceFileIds) ||
      referenceFileIds.length > maxRecurringReferenceFiles ||
      !referenceFileIds.every(id => typeof id === "string" && referenceIdPattern.test(id)))) return undefined;
  if (value.runImmediately !== undefined && typeof value.runImmediately !== "boolean") return undefined;
  if (value.source !== undefined && !recurringSources.some(source => source === value.source)) return undefined;
  if (!title || title.length > 100 || /[\r\n]/.test(title) || !query || query.length > 240 ||
      typeof timeZone !== "string" || timeZone.length > 64 ||
      typeof localTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime) ||
      !Array.isArray(weekdays) || weekdays.length < 1 || weekdays.length > 7 ||
      !weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) return undefined;
  try {
    const canonicalZone = new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
    if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(canonicalZone)) return undefined;
    return { ...(referenceFileIds ? { referenceFileIds: [...new Set(referenceFileIds.map(id => id.toLowerCase()))] } : {}), ...(value.runImmediately !== undefined ? { runImmediately: value.runImmediately } : {}), ...(value.source ? { source: value.source as RecurringTaskSource } : {}), title, query, timeZone: canonicalZone, localTime, weekdays: [...new Set<number>(weekdays)].sort((a, b) => a - b) };
  } catch {
    return undefined;
  }
}
