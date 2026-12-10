"use client";

import type { MouseEvent, ReactNode } from "react";
import Link from "next/link";
import { useLocale } from "next-intl";
import { navigateClient } from "@/lib/client-navigation";
import { FIRST_RUN_WINDOW_DAYS, type FirstRunRow, type FirstRunStatus } from "@/lib/first-run-owed";
import { localizedCopy } from "@/lib/preferences";
import { todayEmailAction } from "@/lib/today-sections";
import styles from "./manager-first-run-owed.module.css";

export type FirstRunViewProps = {
  status: Exclude<FirstRunStatus, "hidden">;
  count: number;
  rows: FirstRunRow[];
  /** Messages from the window that the agent has not read yet. */
  reading: number;
  /** Ids the User marked done here, so a row can offer Undo. */
  settled: ReadonlySet<string>;
  onDone: (row: FirstRunRow) => void;
  onUndo: (row: FirstRunRow) => void;
  onRetry: () => void;
  onDismiss: () => void;
  /** Today: one slim status line instead of a card. Today lists the mail itself. */
  compact?: boolean;
};

function follow(href: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigateClient(href);
  };
}

/**
 * The first-run summary, in presentation only. Every row has one clear way in
 * (open, reply draft) and a Mark done the User chooses; nothing is sent or
 * changed until they act. Copy is inline in the three languages, like the
 * Manager welcome beside it.
 */
export function ManagerFirstRunOwedView({ status, count, rows, reading, settled, onDone, onUndo, onRetry, onDismiss, compact = false }: FirstRunViewProps) {
  const locale = useLocale();
  const l = (en: string, zh: string, ja: string) => localizedCopy(locale, en, zh, ja);
  const days = FIRST_RUN_WINDOW_DAYS;
  const title = l(`What you owe, from the last ${days} days`, `过去 ${days} 天里你欠下的事`, `過去 ${days} 日間であなたが対応すべきこと`);
  const close = <button type="button" className={styles.close} onClick={onDismiss}>{l("Dismiss", "关闭", "閉じる")}</button>;
  if (compact) {
    const owedHeading = l(`${count} ${count === 1 ? "thing needs" : "things need"} you`, `有 ${count} 件事需要你处理`, `対応が必要なものが ${count} 件あります`);
    const line = status === "syncing"
      ? { heading: l("Reading your recent mail…", "正在读取你最近的邮件…", "最近のメールを読み込んでいます…"), note: l("The first sync can take a few minutes.", "首次同步可能需要几分钟。", "初回の同期には数分かかることがあります。"), role: "status" as const }
      : status === "failed"
        ? { heading: l("We couldn’t read your mail yet", "暂时无法读取你的邮件", "メールをまだ読み込めていません"), note: l("Nothing has been checked.", "邮件还没有被检查。", "まだ確認できていません。"), role: "alert" as const }
        : status === "empty"
          ? { heading: l("Nothing you owe in the mail we’ve read", "已读取的邮件中没有你欠下的事", "読み込んだメールに対応が必要なものはありません"), note: "", role: undefined }
          : { heading: owedHeading, note: status === "reading" ? l(`Still reading ${reading} recent ${reading === 1 ? "email" : "emails"}. This list may grow.`, `仍在读取 ${reading} 封最近的邮件，这份清单可能会增加。`, `最近のメール ${reading} 件をまだ読み込み中です。リストは増える可能性があります。`) : "", role: status === "reading" ? "status" as const : undefined };
    return <section className={styles.banner} aria-label={title} aria-busy={status === "syncing" || undefined}>
      <strong className={styles.bannerHeading}>{line.heading}</strong>
      {line.note ? <span className={styles.bannerNote} role={line.role}>{line.note}</span> : null}
      <span className={styles.bannerActions}>
        {status === "failed" ? <>
          <button type="button" className={styles.bannerButton} onClick={onRetry}>{l("Try again", "重试", "再試行")}</button>
          <Link href={"/settings/email" as never} className={styles.bannerButton} onClick={follow("/settings/email")}>{l("Mailbox settings", "邮箱设置", "メール設定")}</Link>
        </> : null}
        <button type="button" className={styles.bannerButton} onClick={onDismiss}>{l("Dismiss", "关闭", "閉じる")}</button>
      </span>
    </section>;
  }
  const shell = (heading: string, body: ReactNode, busy = false) => <section className={styles.card} aria-label={title} aria-busy={busy || undefined}>
    <div className={styles.head}><h3 className={styles.heading}>{heading}</h3>{close}</div>
    {body}
  </section>;

  if (status === "syncing") {
    return shell(l("Reading your recent mail…", "正在读取你最近的邮件…", "最近のメールを読み込んでいます…"), <>
      <div className={styles.progress} aria-hidden="true"><span style={{ width: "35%" }} /></div>
      <p className={styles.note} role="status">{l(
        "Your first sync can take a few minutes. We won’t say you’re all clear until your mail has been read.",
        "首次同步可能需要几分钟。在读完你的邮件之前，我们不会告诉你“一切都已处理”。",
        "初回の同期には数分かかることがあります。メールを読み終えるまで、「すべて完了」とは表示しません。")}</p>
    </>, true);
  }
  if (status === "failed") {
    return shell(l("We couldn’t read your mail yet", "暂时无法读取你的邮件", "メールをまだ読み込めていません"), <>
      <p className={styles.note} role="alert">{l(
        "This is not an all-clear: nothing has been checked. Try again, or check the mailbox connection in Settings.",
        "这不代表没有待办：邮件还没有被检查。请重试，或在设置中检查邮箱连接。",
        "「対応なし」という意味ではありません。まだ確認できていません。再試行するか、設定でメールの接続を確認してください。")}</p>
      <div className={styles.buttons}>
        <button type="button" className={styles.retry} onClick={onRetry}>{l("Try again", "重试", "再試行")}</button>
        <Link href={"/settings/email" as never} className={styles.link} onClick={follow("/settings/email")}>{l("Mailbox settings", "邮箱设置", "メール設定")}</Link>
      </div>
    </>);
  }
  if (status === "empty") {
    return shell(l("Nothing you owe in the mail we’ve read", "已读取的邮件中没有你欠下的事", "読み込んだメールに対応が必要なものはありません"), <>
      <p className={styles.note}>{l(
        `We found no unfinished requests in the last ${days} days. New mail is checked as it arrives.`,
        `过去 ${days} 天内没有发现未完成的请求。新邮件到达时会自动检查。`,
        `過去 ${days} 日間に未対応の依頼は見つかりませんでした。新着メールは届き次第確認します。`)}</p>
      <div className={styles.buttons}><button type="button" className={styles.retry} onClick={onRetry}>{l("Check again", "再次检查", "もう一度確認")}</button></div>
    </>);
  }

  const heading = l(`${count} ${count === 1 ? "thing needs" : "things need"} you`, `有 ${count} 件事需要你处理`, `対応が必要なものが ${count} 件あります`);
  return shell(heading, <>
    {status === "reading" && <p className={styles.note} role="status">{l(
      `Still reading ${reading} recent ${reading === 1 ? "email" : "emails"}. This list may grow.`,
      `仍在读取 ${reading} 封最近的邮件，这份清单可能会增加。`,
      `最近のメール ${reading} 件をまだ読み込み中です。リストは増える可能性があります。`)}</p>}
    <ul className={styles.list}>
      {rows.map(row => {
        const { message } = row;
        const id = message.id, href = "/inbox?message=" + encodeURIComponent(id);
        const action = todayEmailAction(message) || message.subject;
        const reason = message.triage.reason || message.triage.summary;
        const from = message.sender || message.fromEmail;
        const label = row.kind === "draft" ? l("Open reply draft", "打开回复草稿", "返信下書きを開く")
          : row.kind === "reply" ? l("Reply", "回复", "返信する") : l("Open", "打开", "開く");
        const doneLabel = l("Mark done", "标记完成", "完了にする");
        return <li key={id} className={styles.row}>
          <span className={styles.action}>{action}</span>
          <span className={styles.from}>{from}</span>
          {reason && <span className={styles.reason}>{l("Why: ", "原因：", "理由：")}{reason}</span>}
          {settled.has(id)
            ? <div className={styles.buttons}>
              <span className={styles.note} role="status">{l("Marked done", "已标记完成", "完了にしました")}</span>
              <button type="button" className={styles.done} onClick={() => onUndo(row)}>{l("Undo", "撤销", "元に戻す")}</button>
            </div>
            : <div className={styles.buttons}>
              <Link href={href as never} className={styles.link} onClick={follow(href)} aria-label={`${label}: ${action}`}>{label}</Link>
              <button type="button" className={styles.done} onClick={() => onDone(row)} aria-label={`${doneLabel}: ${action}`}>{doneLabel}</button>
            </div>}
        </li>;
      })}
    </ul>
    <Link href="/today" className={styles.more} onClick={follow("/today")}>
      {count > rows.length
        ? l(`See all ${count} in Today`, `在 Today 中查看全部 ${count} 件`, `Todayで ${count} 件すべて見る`)
        : l("Open Today", "打开 Today", "Todayを開く")}
    </Link>
  </>);
}
