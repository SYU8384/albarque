"use client";

import type { MouseEvent } from "react";
import Link from "next/link";
import { useLocale } from "next-intl";
import { navigateClient } from "@/lib/client-navigation";
import { localizedCopy } from "@/lib/preferences";
import { todayEmailAction } from "@/lib/today-sections";
import type { InboxMessageListItem } from "@/lib/types";
import { useOptionalTodayProjection } from "../today/today-projection-context";
import styles from "./manager-welcome-focus.module.css";

/** How many requests the opener names. The rest are one link away in Today. */
export const WELCOME_FOCUS_LIMIT = 5;

/** The requests worth naming first: urgent ones, then the order Today already uses. */
export function welcomeFocusRows(mail: InboxMessageListItem[]) {
  return mail
    .map((message, index) => ({ message, index }))
    .sort((a, b) => Number(b.message.triage.priority === "high") - Number(a.message.triage.priority === "high") || a.index - b.index)
    .slice(0, WELCOME_FOCUS_LIMIT)
    .map(row => row.message);
}

/**
 * What the Manager says first: how many requests need the User, and the top
 * few, from the same Today projection the Today page shows. Reads only; it
 * starts no inference and writes nothing. Says nothing until Today has loaded,
 * and nothing if the inbox could not be read, rather than claiming "all clear".
 */
export function ManagerWelcomeFocus({ onAsk }: { onAsk: (prompt: string) => void }) {
  const locale = useLocale();
  const l = (en: string, zh: string, ja: string) => localizedCopy(locale, en, zh, ja);
  const host = useOptionalTodayProjection();
  if (!host || host.inboxLoading || host.proposalsLoading || host.failed.inbox || host.failed.proposals) return null;
  const { projection } = host;
  const count = projection.needsActionCount;
  const rows = welcomeFocusRows(projection.visibleMail);
  const heading = count === 0
    ? l("You’re all caught up.", "你已经处理完了。", "対応が必要なものはありません。")
    : l(`${count} ${count === 1 ? "thing needs" : "things need"} you`, `有 ${count} 件事需要你处理`, `対応が必要なものが ${count} 件あります`);
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigateClient("/today");
  };
  return <section className={styles.focus} aria-label={l("What needs you", "需要你处理的事", "対応が必要なもの")}>
    <h3 className={styles.heading}>{heading}</h3>
    {rows.length > 0 && <ul className={styles.list}>
      {rows.map(message => {
        const action = todayEmailAction(message) || message.subject;
        const from = message.sender || message.fromEmail;
        return <li key={message.id}>
          <button type="button" onClick={() => onAsk(l(
            `Help me with this: “${action}” (email from ${from}: ${message.subject}).`,
            `请帮我处理这件事：“${action}”（来自 ${from} 的邮件：${message.subject}）。`,
            `これを手伝ってください：「${action}」（${from}からのメール：${message.subject}）。`))}>
            <span className={styles.action}>{action}</span>
            <span className={styles.from}>{from}</span>
          </button>
        </li>;
      })}
    </ul>}
    {count > 0 && <Link href="/today" className={styles.more} onClick={follow}>
      {count > rows.length
        ? l(`See all ${count} in Today`, `在 Today 中查看全部 ${count} 件`, `Todayで ${count} 件すべて見る`)
        : l("Open Today", "打开 Today", "Todayを開く")}
    </Link>}
  </section>;
}
