"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useMailAccounts } from "@/components/email/use-mail-accounts";
import {
  claimFirstRun,
  noteMailboxConnected,
  firstRunOwed,
  firstRunStatus,
  unreadRecentCount,
  writeFirstRun,
  type FirstRunRow,
} from "@/lib/first-run-owed";
import { startBackoffPolling } from "@/lib/visible-polling";
import { emailIdsOf, reopenEmailsInInbox, requestQueueOf, settleEmailsInInbox } from "../today/today-mail-sync";
import { useOptionalTodayProjection } from "../today/today-projection-context";
import { useManagerWorkspace } from "./ManagerWorkspaceProvider";
import { ManagerFirstRunOwedView } from "./ManagerFirstRunOwedView";

export { ManagerFirstRunOwedView, type FirstRunViewProps } from "./ManagerFirstRunOwedView";

/**
 * Shown once, in the Manager welcome, after the User connects a mailbox, in
 * place of the plain "what needs you" list. It reads the Today projection and
 * the mailbox sync state; it starts no inference and writes only when the User
 * marks a request done. `fallback` is shown whenever the summary does not apply.
 * `armNow` arms it for a mailbox that was just connected (Today, after a first OAuth sign-in);
 * it is read in this effect because a parent's effect would run after the claim.
 */
export function ManagerFirstRunOwed({ fallback, armNow = false, compact = false }: { fallback: ReactNode; armNow?: boolean; compact?: boolean }) {
  const { userId } = useManagerWorkspace();
  const host = useOptionalTodayProjection();
  const accountState = useMailAccounts(true);
  const [stored, setStored] = useState<"armed" | "dismissed" | undefined>();
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (armNow) noteMailboxConnected();
    setStored(claimFirstRun(userId));
  }, [userId, armNow]);
  const waiting = !host || host.inboxLoading || accountState.accounts.some(account => !account.last_sync_at);
  const { refresh } = accountState;
  const reload = host?.reload;
  useEffect(() => {
    if (stored !== "armed" || !waiting) return;
    return startBackoffPolling(15_000, () => { setNow(new Date()); void refresh(); reload?.(); });
  }, [stored, waiting, refresh, reload]);

  const mail = host?.projection.visibleMail ?? [];
  const { count, rows } = firstRunOwed(mail, now);
  const reading = host ? unreadRecentCount(host.inboxMessages, now) : 0;
  const status = firstRunStatus({
    armed: stored === "armed",
    accountsLoaded: accountState.loaded && !accountState.error,
    accounts: accountState.accounts,
    inboxLoading: !host || host.inboxLoading || host.proposalsLoading,
    inboxFailed: Boolean(host && host.failed.inbox) || (accountState.loaded && accountState.error),
    owed: count,
    reading,
  });
  if (status === "hidden") return <>{fallback}</>;

  const settle = async (row: FirstRunRow, back: boolean) => {
    const ids = emailIdsOf(row.message);
    const ok = back ? await reopenEmailsInInbox(ids, requestQueueOf(row.message)) : await settleEmailsInInbox(ids);
    if (!ok) return;
    setSettled(current => {
      const next = new Set(current);
      if (back) next.delete(row.message.id); else next.add(row.message.id);
      return next;
    });
    reload?.();
  };
  return <ManagerFirstRunOwedView
    status={status} count={count} rows={rows} reading={reading} settled={settled} compact={compact}
    onDone={row => void settle(row, false)} onUndo={row => void settle(row, true)}
    onRetry={() => { setNow(new Date()); void refresh(); reload?.(); }}
    onDismiss={() => { writeFirstRun(userId, "dismissed"); setStored("dismissed"); }} />;
}
