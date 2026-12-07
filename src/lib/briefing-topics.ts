import type { EmailSummaryGroup, EmailSummarySourceItem, EmailSummaryTopic } from "./types";

export function meaningfulBriefingAction(value?: string) {
  return value && !/^(?:no action|none\b|nothing to do|无需|不需要|暂无行动)/i.test(value.trim()) ? value : undefined;
}

export function fallbackBriefingTopics(items: EmailSummarySourceItem[]): EmailSummaryTopic[] {
  const threads = new Map<string, EmailSummarySourceItem[]>();
  for (const item of items) {
    const key = item.threadId ? `thread:${item.threadId}` : `message:${item.messageId}`;
    threads.set(key, [...(threads.get(key) ?? []), item]);
  }
  return [...threads].map(([id, messages]) => {
    const sorted = [...messages].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    const latest = sorted[0];
    const outstanding = [...new Set(messages.flatMap(item => item.actionItems).map(meaningfulBriefingAction).filter((text): text is string => Boolean(text)))];
    const summary = [latest.summary || latest.subject, ...outstanding].filter(Boolean).join(" ");
    const actionSource = sorted.find(item => item.draftId) ?? sorted.find(item => item.triageQueue === "needs_reply");
    return { id, title: latest.subject.replace(/^(?:(?:re|fw|fwd):\s*)+/i, ""), summary,
      sourceMessageIds: sorted.map(message => message.messageId),
      sources: sorted.map(message => ({ messageId: message.messageId, subject: message.subject })),
      actions: actionSource ? [{ kind: actionSource.draftId ? "review_draft" as const : "draft_reply" as const, messageId: actionSource.messageId }] : [] };
  });
}

/** All references must originate in the exact bounded payload supplied to the runtime. */
export function validateBriefingGroups(groups: EmailSummaryGroup[], supplied: EmailSummarySourceItem[]): EmailSummaryGroup[] {
  const byId = new Map(supplied.map(item => [item.messageId, item]));
  const seen = new Set<string>();
  const validated = groups.map(group => {
    const topics = group.topics?.length ? group.topics : group.items.map(item => ({ id: item.id, title: item.topic || item.subject, summary: item.summary, sourceMessageIds: [item.messageId || supplied.find(source => source.messageId === item.id || source.draftId === item.id)?.messageId || ""], actions: [] }));
    return { ...group, items: [], topics: topics.map(topic => {
      if (!topic.sourceMessageIds.length || topic.sourceMessageIds.some(id => !byId.has(id) || seen.has(id))) throw new Error("Briefing contains an invalid or duplicate source reference.");
      const ids = [...new Set(topic.sourceMessageIds)];
      ids.forEach(id => seen.add(id));
      const actions = (topic.actions ?? []).filter(action => ids.includes(action.messageId) && (action.kind === "draft_reply" || action.kind === "review_draft"));
      return { ...topic, sourceMessageIds: ids, sources: ids.map(messageId => ({ messageId, subject: byId.get(messageId)!.subject })),
        actions: actions.map(action => ({ kind: action.kind === "draft_reply" && byId.get(action.messageId)?.draftId ? "review_draft" as const : action.kind, messageId: action.messageId })) };
    }) };
  });
  if (seen.size !== byId.size) throw new Error("Briefing omitted supplied sources.");
  return validated;
}
