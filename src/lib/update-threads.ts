import type { ChatMessage } from "./types";
import { isPublishedUpdate, updateMessageText } from "./update-message";
import { calendarTitle, explicitlyReplacesOccurrence } from "./updates-calendar-revision";

export type UpdateOccurrence = { title: string; startsAt: string; endsAt?: string; location?: string; timeZone: string };
export type UpdateThreadSource = { id: string; account: string; thread: string; sender?: string; deliveryKey?: string; event?: UpdateOccurrence };
export type UpdateThreadSummary = {
  rootId: string; messageIds: string[]; sourceIds?: string[]; unreadCount: number; updateCount: number; unreadUpdateCount?: number; read: boolean; firstUnreadId?: string;
};
export type UpdateThread = { card: ChatMessage; messages: ChatMessage[]; memberIds: string[] };
export function updatePrimarySources(message: ChatMessage) {
  return message.calendarGap ? [message.calendarGap.sourceId] : message.proactive?.sourceMessageId ? [message.proactive.sourceMessageId]
    : message.updateFinding?.sources.filter(source => source.type === "email").slice(0, 1).map(source => source.id) ?? [];
}
const importance = (message: ChatMessage) => message.updateFinding?.importance ?? message.proactive?.highlight?.importance;
const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
const ascending = (a: ChatMessage, b: ChatMessage) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id);
function occurrence(message: ChatMessage, sources: Map<string, UpdateThreadSource>) {
  return message.calendarGap?.event ?? updatePrimarySources(message).map(id => sources.get(id)?.event).find(Boolean);
}
function quotes(message: ChatMessage) {
  return message.proactive?.highlight?.evidence?.map(e => e.quote)
    ?? message.updateFinding?.sources.flatMap(source => source.quotes ?? []) ?? [];
}
function aliases(message: ChatMessage, sources: Map<string, UpdateThreadSource>) {
  const result = updatePrimarySources(message).map(id => "email:" + id);
  for (const id of updatePrimarySources(message)) {
    const source = sources.get(id);
    if (source) {
      result.push(JSON.stringify(["mail-thread", source.account, source.thread]));
      if (source.deliveryKey) result.push("delivery:" + source.deliveryKey);
    }
  }
  const key = importance(message)?.situationKey;
  if (key && !updatePrimarySources(message).length) result.push("situation:" + key);
  // Object identity is useful only for single-object developments, not comparisons or travel concerns.
  if (!message.updateFinding?.calendarComparison && !message.updateFinding?.scheduleRisks?.length) {
    const refs = message.updateFinding?.sources ?? [];
    if (refs.length === 1 && refs[0].type !== "email") result.push(refs[0].type + ":" + refs[0].id);
  }
  return result;
}
function explicitlyMovesTime(evidence: string[], left: UpdateOccurrence, right: UpdateOccurrence) {
  const day = (event: UpdateOccurrence) => new Intl.DateTimeFormat("en-CA", {timeZone:event.timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(event.startsAt));
  if (day(left) !== day(right)) return false;
  const clock = (event: UpdateOccurrence) => {
    const parts = new Intl.DateTimeFormat("en-US",{timeZone:event.timeZone,hour:"numeric",minute:"numeric",hour12:false}).formatToParts(new Date(event.startsAt));
    const hour=Number(parts.find(p=>p.type==="hour")?.value), minute=Number(parts.find(p=>p.type==="minute")?.value);
    return new RegExp(`(?:^|\\D)(?:${hour}|${hour%12||12})\\s*(?::|時|点)\\s*0?${minute}(?:分|\\D|$)`,"u");
  };
  const oldTime=clock(left),newTime=clock(right);
  return evidence.some(quote=>{
    if (/\b(?:not|may|might|could|if|proposed|pending)\b|未定|如果|尚未/i.test(quote)) return false;
    const move=quote.normalize("NFKC").match(/(?:moved|rescheduled|changed)\s+(?:from\s+)?(.+?)\s+to\s+(.+)|(.+?)から(.+?)に(?:変更|移動)|(?:由|从)(.+?)(?:改为|调整为|至)(.+)/i);
    if (!move) return false;
    const from=move[1]??move[3]??move[5],to=move[2]??move[4]??move[6];
    return oldTime.test(from)&&newTime.test(to)&&!newTime.test(from)&&!oldTime.test(to);
  });
}
function sameEvent(a: ChatMessage, b: ChatMessage, sources: Map<string, UpdateThreadSource>) {
  if (a.updateSnapshotRootId && (a.updateSnapshotRootId === b.id || a.updateSnapshotRootId === b.updateSnapshotRootId) ||
      b.updateSnapshotRootId === a.id) return true;
  const leftReview = a.updateFinding?.calendarReview?.key;
  const rightReview = b.updateFinding?.calendarReview?.key;
  if (leftReview || rightReview) return leftReview === rightReview;
  const left = occurrence(a, sources), right = occurrence(b, sources);
  const shared = aliases(a, sources).some(key => aliases(b, sources).includes(key));
  if (left && right) {
    if (calendarTitle(left.title) !== calendarTitle(right.title)) return false;
    const sameStart = Date.parse(left.startsAt) === Date.parse(right.startsAt);
    const evidence = quotes(b);
    const moved = !sameStart && shared && evidence.length > 0 && (explicitlyReplacesOccurrence(evidence, left.startsAt, right.startsAt, right.timeZone) || explicitlyMovesTime(evidence,left,right));
    if (!sameStart && !moved) return false; // Separate recurring occurrences never collapse by a subject/thread alone.
    if (shared) return true;
    const accounts = (message: ChatMessage) => updatePrimarySources(message).map(id => sources.get(id)?.account).filter(Boolean);
    const senders = (message: ChatMessage) => updatePrimarySources(message).map(id => sources.get(id)?.sender).filter(Boolean);
    return sameStart && accounts(a).some(account => accounts(b).includes(account)) && senders(a).some(sender => senders(b).includes(sender));
  }
  return shared;
}
function describesEvent(message: ChatMessage, event: UpdateOccurrence) {
  const text = calendarTitle(updateMessageText(message));
  if (!text.includes(calendarTitle(event.title)) || !event.location || !text.includes(calendarTitle(event.location))) return false;
  const at = new Date(event.startsAt);
  if (!Number.isFinite(at.getTime())) return false;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: event.timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false }).formatToParts(at);
  const part = (key: string) => Number(parts.find(p => p.type === key)?.value);
  const fullMonth = new Intl.DateTimeFormat("en-US", { timeZone: event.timeZone, month: "long" }).format(at).toLowerCase();
  const month = new Intl.DateTimeFormat("en-US", { timeZone: event.timeZone, month: "short" }).format(at).toLowerCase();
  const day = part("day"), hour = part("hour"), minute = part("minute");
  const date = [calendarTitle(event.startsAt.slice(0,10)), `${month} ${day}`, `${fullMonth} ${day}`, `${part("month")}月${day}日`];
  const times = [`${hour} ${String(minute).padStart(2,"0")}`, `${hour % 12 || 12} ${String(minute).padStart(2,"0")}`];
  return date.some(value => text.includes(value)) && times.some(value => text.includes(value));
}
function duplicate(a: ChatMessage, b: ChatMessage, sources: Map<string, UpdateThreadSource>) {
  // Verified copies of the very same receipt do not become a new development
  // merely because separate mailbox assessments worded their summaries differently.
  // Keep calendar gap recovery and calendar discrepancy reassessments independent so
  // citing another mailbox copy of an unchanged email never hides a newer calendar review.
  if (!a.calendarGap && !b.calendarGap && !a.updateFinding?.calendarReview && !b.updateFinding?.calendarReview) {
    const left = updatePrimarySources(a).map(id => sources.get(id)).filter((source): source is UpdateThreadSource => Boolean(source));
    const right = updatePrimarySources(b).map(id => sources.get(id)).filter((source): source is UpdateThreadSource => Boolean(source));
    if (left.some(first => first?.deliveryKey && right.some(second => second?.deliveryKey === first.deliveryKey && second.account !== first.account))) return true;
  }
  const ak = importance(a)?.changeKey, bk = importance(b)?.changeKey;
  if (ak && bk) return ak === bk;
  if (normalize(updateMessageText(a)) === normalize(updateMessageText(b))) return true;
  // The missing-calendar path may repeat a complete briefing from the very same receipt.
  // It must still recover facts absent from an earlier incomplete publication (e.g. a ticket).
  const gap = b.calendarGap ? b : undefined;
  const other = a;
  if (!gap?.calendarGap || !other.proactive || other.proactive.sourceMessageId !== gap.calendarGap.sourceId) return false;
  return describesEvent(other, gap.calendarGap.event);
}

function sourceSnapshotKey(message: ChatMessage) {
  if (message.calendarGap) return JSON.stringify([message.calendarGap.sourceId,message.calendarGap.sourceVersion]);
  const versions = message.proactive?.highlight?.sourceVersions?.map(source => [source.messageId,source.version])
    ?? message.updateFinding?.sources.map(source => [source.type,source.id,source.version]);
  return versions?.length ? JSON.stringify(versions) : "";
}

/** Project immutable publications into event conversations. Prose/subjects alone never establish identity. */
export function groupUpdateThreads(messages: ChatMessage[], sources: UpdateThreadSource[] = [], readAt = "1970-01-01") : UpdateThread[] {
  const bySource = new Map(sources.map(source => [source.id, source]));
  const groups: Array<{ all: ChatMessage[]; visible: ChatMessage[] }> = [];
  for (const message of [...messages].filter(isPublishedUpdate).sort(ascending)) {
    const matches = groups.filter(group => group.all.some(prior => sameEvent(prior, message, bySource)) &&
      group.all.every(prior => !occurrence(prior, bySource) || !occurrence(message, bySource) || sameEvent(prior, message, bySource)));
    // Ambiguous evidence is kept separate instead of bridging distinct occurrences.
    const group = matches.length === 1 ? matches[0] : { all: [], visible: [] };
    if (!matches.length || matches.length > 1) groups.push(group);
    group.all.push(message);
    const last = group.visible.at(-1);
    const snapshot = sourceSnapshotKey(message);
    const repeated = last && duplicate(last,message,bySource) || group.visible.some(prior =>
      (Boolean(snapshot) && sourceSnapshotKey(prior) === snapshot || Boolean(message.calendarGap && prior.proactive)) && duplicate(prior,message,bySource));
    if (!repeated) group.visible.push(message);
  }
  return groups.map(group => {
    const latest = group.visible.at(-1)!;
    const unread = group.visible.filter(message => !message.updateReadAt && Date.parse(message.createdAt ?? "") > Date.parse(readAt));
    const summary: UpdateThreadSummary = { rootId: group.visible[0].id, messageIds: group.all.map(message => message.id), sourceIds: [...new Set(group.all.flatMap(updatePrimarySources))],
      unreadCount: unread.length, updateCount: group.visible.length - 1, unreadUpdateCount: unread.filter(message => message.id !== group.visible[0].id).length, read: !unread.length, firstUnreadId: unread[0]?.id };
    return { card: { ...latest, updateThread: summary }, messages: group.visible, memberIds: summary.messageIds };
  }).sort((a,b) => ascending(b.card,a.card));
}
