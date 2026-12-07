export type TodaySourceKind = "project" | "task" | "email";
export type TodaySource = { key: string; kind: TodaySourceKind; id: string; version?: string };
export type TodayScope = { day: string; sources: TodaySource[]; selectedKey?: string };
export type TodayContext = { now: string; day: string; timeZone: string; selectedKey?: string; sources: Array<TodaySource & { title: string; evidence: unknown }>; schedule: unknown[]; incomplete: boolean };
export type TodayFocus = { work: Array<{ key: string; reason: string }>; mail: Array<{ key: string; reason: string }>; assessedAt: string; incomplete: boolean };

export function parseTodayScope(value: unknown): TodayScope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("TODAY_INVALID_SCOPE");
  const v = value as Record<string, unknown>;
  if (typeof v.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.day) || !Array.isArray(v.sources) || v.sources.length > 60) throw new Error("TODAY_INVALID_SCOPE");
  const seen = new Set<string>();
  const sources = v.sources.map(source => {
    if (!source || typeof source !== "object") throw new Error("TODAY_INVALID_SCOPE");
    const s = source as Record<string, unknown>;
    if (typeof s.key !== "string" || !s.key || s.key.length > 600 || seen.has(s.key) || !["project", "task", "email"].includes(String(s.kind)) || typeof s.id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s.id)) throw new Error("TODAY_INVALID_SCOPE");
    seen.add(s.key);
    return { key: s.key, kind: s.kind as TodaySourceKind, id: s.id.toLowerCase() };
  });
  if (v.selectedKey !== undefined && (typeof v.selectedKey !== "string" || !seen.has(v.selectedKey))) throw new Error("TODAY_INVALID_SCOPE");
  return { day: v.day, sources, ...(v.selectedKey ? { selectedKey: v.selectedKey as string } : {}) };
}

export function parseTodayFocus(value: unknown, sources: Pick<TodaySource, "key" | "kind">[]): Omit<TodayFocus, "assessedAt" | "incomplete"> | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>, seen = new Set<string>();
  const parse = (list: unknown, email: boolean) => {
    if (!Array.isArray(list) || list.length > 60) return null;
    const rows: Array<{ key: string; reason: string }> = [];
    for (const row of list) {
      if (!row || typeof row !== "object" || typeof row.key !== "string" || seen.has(row.key) || typeof row.reason !== "string" || !row.reason.trim() || row.reason.length > 400) return null;
      const source = sources.find(s => s.key === row.key && (s.kind === "email") === email);
      if (!source) return null;
      seen.add(row.key); rows.push({ key: row.key, reason: row.reason.trim() });
    }
    return rows;
  };
  const work = parse(v.work, false), mail = parse(v.mail, true);
  return work && mail ? { work, mail } : null;
}
