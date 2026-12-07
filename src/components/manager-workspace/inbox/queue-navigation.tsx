"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type { InboxViewCounts, MailStatus } from "@/lib/types";
import { allInboxQueues, inboxQueueTotals } from "@/lib/inbox-queues";
import styles from "./queue-navigation.module.css";

export function InboxQueueNavigation({ selected, counts, unreadCounts, unreadOnly, onSelect, onIntent }: {
  selected: MailStatus[];
  counts: InboxViewCounts | null;
  unreadCounts: InboxViewCounts | null;
  unreadOnly: boolean;
  onSelect: (queues: MailStatus[]) => void;
  onIntent: (queues: MailStatus[]) => void;
}) {
  const t = useTranslations("inbox.queues");
  const workflow = useTranslations("inbox.classification");
  const id = useId();
  const total = inboxQueueTotals(selected, counts, unreadCounts, unreadOnly);
  const name = selected.length ? allInboxQueues.filter(queue => queue !== "waiting" && selected.includes(queue)).map(queue => workflow(`workflows.${queue}`)).join(t("or")) : t("all");
  function button(queue?: MailStatus) {
    const scope = queue ? [queue] : [];
    const active = queue ? selected.length === 1 && selected[0] === queue : selected.length === 0;
    const value = inboxQueueTotals(scope, counts, unreadCounts, unreadOnly);
    const title = queue ? workflow(`workflows.${queue}`) : t("all");
    const detailsId = `${id}-${queue ?? "all"}`;
    return <button key={queue ?? "all"} type="button" className={styles.queue} aria-pressed={active} aria-label={title} aria-describedby={detailsId}
      onClick={event => onSelect(queue && (event.ctrlKey || event.metaKey || event.shiftKey) ? selected.includes(queue) ? selected.filter(value => value !== queue) : [...selected, queue] : scope)} onPointerEnter={() => onIntent(scope)} onFocus={() => onIntent(scope)}>
      <span className={styles.name}>{title}<strong aria-label={value.matching === null ? t("loading") : t(unreadOnly ? "unreadCount" : "messageCount", { count: value.matching })}>{value.matching ?? "—"}</strong></span>
      <span id={detailsId} className="om-sr-only">{value.matching === null ? t("loading") : t(unreadOnly ? "unreadCount" : "messageCount", { count: value.matching })}. {queue ? workflow(`descriptions.${queue}`) : t("allScope")}</span>
    </button>;
  }
  return <section className={styles.root} aria-labelledby={id}>
    <div className={styles.heading}><h2 id={id}>{t("heading")}</h2></div>
    <nav aria-label={t("heading")}>
      <div className={styles.options}>{button()}{allInboxQueues.filter(queue => queue !== "waiting").map(queue => button(queue))}</div>
    </nav>
    <p className="om-sr-only" role="status">{t("current", { name })} · {total.matching === null ? t("loading") : t(unreadOnly ? "unreadCount" : "messageCount", { count: total.matching })}{selected.length > 1 ? ` · ${t("union")}` : ""}</p>
  </section>;
}
