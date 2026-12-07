"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { StatusBadge } from "@/components/primitives/StatusBadge";
import { REPLY_NAME_PLACEHOLDERS } from "@/lib/email-language";
import { useQueuedDraftSend } from "@/components/email/use-queued-draft-send";
import type { EmailDraftRevision } from "@/lib/api/email-drafts";

export type EmailReplyPacket = {
  id: string;
  messageId: string;
  subject: string;
  fromEmail: string;
  receivedAt: string;
  triageQueue: string;
  triagePriority?: string | null;
  summary: string;
  actionItems: string[];
  draft: {
    state: string;
    revisionCount: number;
    preparedAt: string;
    staleReason: "thread_reply" | "queue_change" | null;
    staleAt: string | null;
    replyLanguage: string | null;
    bodyPreview: string;
  };
  siblingPacketIds: string[];
};

type Revision = EmailDraftRevision;

type ActionKind = "approve_send" | "revise" | "reject" | "open" | "save_name";

const reasonLabels: Record<string, { en: string; ja: string; zh: string }> = {
  initial: { en: "initial draft", ja: "初稿", zh: "初稿" },
  thread_reply: { en: "regenerated — thread moved on", ja: "再生成 — 线程继续", zh: "重新生成 — 线程有新回复" },
  manual_revise: { en: "manually revised", ja: "手动修改", zh: "手动修改" },
  queue_change: { en: "queue changed", ja: "队列变更", zh: "队列变更" },
  regeneration: { en: "regenerated", ja: "再生成", zh: "重新生成" }
};

const staleReasonLabel: Record<string, string> = {
  thread_reply: "sender replied in thread",
  queue_change: "queue changed"
};

const PLACEHOLDER_TOKENS = Object.values(REPLY_NAME_PLACEHOLDERS);
const UNRESOLVED_PLACEHOLDER_PATTERN = /\[(?:name|recipient)\]/iu;

function hasUnresolvedPlaceholder(body: string) {
  if (UNRESOLVED_PLACEHOLDER_PATTERN.test(body)) return true;
  return PLACEHOLDER_TOKENS.some((token) => body.includes(token));
}

const LANGUAGE_LABELS: Record<string, string> = { en: "English", ja: "日本語", zh: "中文", ko: "한국어" };

function detectGreetingName(bodyPreview: string) {
  const firstContent = bodyPreview.split("\n").find((line) => Boolean(line.trim()))?.trim() ?? "";
  if (hasUnresolvedPlaceholder(firstContent)) return "";
  const match = firstContent.match(/^(?:hi|hello|dear)\s+(.+?)[,，:：]?$/iu);
  return match?.[1]?.trim() ?? "";
}

function localeKey(locale: string): "en" | "ja" | "zh" {
  if (locale.startsWith("zh")) return "zh";
  if (locale.startsWith("ja")) return "ja";
  return "en";
}

function reasonText(reason: keyof typeof reasonLabels, locale: string) {
  const key = localeKey(locale);
  return reasonLabels[reason]?.[key] ?? reason;
}

function formatRelative(value: string, locale: string) {
  try {
    const then = new Date(value).getTime();
    const diffMs = Date.now() - then;
    const minutes = Math.round(diffMs / 60000);
    if (minutes < 1) return { en: "just now", ja: "たった今", zh: "刚刚" }[localeKey(locale)];
    if (minutes < 60) {
      const t = localeKey(locale);
      return t === "zh" ? `${minutes} 分钟前` : t === "ja" ? `${minutes}分前` : `${minutes}m ago`;
    }
    const hours = Math.round(minutes / 60);
    if (hours < 24) {
      const t = localeKey(locale);
      return t === "zh" ? `${hours} 小时前` : t === "ja" ? `${hours}時間前` : `${hours}h ago`;
    }
    const days = Math.round(hours / 24);
    {
      const t = localeKey(locale);
      return t === "zh" ? `${days} 天前` : t === "ja" ? `${days}日前` : `${days}d ago`;
    }
  } catch {
    return value;
  }
}

export function EmailReplyPacketsSection({
  packets,
  locale,
  onChanged,
  onOpenMessage,
  onSiblingNavigate
}: {
  packets: EmailReplyPacket[];
  locale: string;
  onChanged?: () => void | Promise<void>;
  onOpenMessage?: (messageId: string) => void;
  onSiblingNavigate?: (packetId: string) => void;
}) {
  const { mailDrafts } = useProductTransport();
  const queuedSend = useQueuedDraftSend();
  const t = useTranslations("approvals");
  const [busy, setBusy] = useState<Record<string, ActionKind | undefined>>({});
  const [error, setError] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Record<string, { draft?: boolean; history?: boolean }>>({});
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});

  const grouped = useMemo(() => {
    const shown = packets.filter((p) => !queuedSend.wasSent(p.id));
    const stale = shown.filter((p) => p.draft.staleReason);
    const fresh = shown.filter((p) => !p.draft.staleReason);
    return [...fresh, ...stale];
  }, [packets, queuedSend]);

  const run = useCallback(
    async (packet: EmailReplyPacket, kind: ActionKind, feedback?: string): Promise<void> => {
      setBusy((current) => ({ ...current, [packet.id]: kind }));
      setError((current) => {
        const next = { ...current };
        delete next[packet.id];
        return next;
      });
      try {
        if (kind === "approve_send") {
          // Returns once queued; the send-safety toast offers Undo. The packet
          // shows Sending… until the send settles, then the list reloads.
          await queuedSend.send(packet.id, "Send failed", undefined, () => void onChanged?.());
        } else if (kind === "revise") {
          await mailDrafts.regenerateEmailDraft(
            packet.id,
            { feedback: feedback ?? "", revisionReason: "manual_revise" },
            "Regenerate failed"
          );
        } else if (kind === "reject") {
          await mailDrafts.patchEmailDraft(packet.id, { state: "rejected" }, "Reject failed");
        } else if (kind === "save_name") {
          await mailDrafts.patchEmailDraft(
            packet.id,
            { recipientName: feedback ?? "", recipientLanguage: packet.draft.replyLanguage ?? undefined },
            "Save failed"
          );
          setNameEdits((current) => {
            const next = { ...current };
            delete next[packet.id];
            return next;
          });
        }
        await onChanged?.();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError((current) => ({ ...current, [packet.id]: message }));
      } finally {
        setBusy((current) => {
          const next = { ...current };
          delete next[packet.id];
          return next;
        });
      }
    },
    [onChanged, mailDrafts, queuedSend]
  );

  if (packets.length === 0) return null;

  return (
    <section aria-label={t("email_section_label")} className="approvals-email-section">
      <div className="approvals-email-section-header">
        <h2 className="approvals-section-title">{t("email_section_title")}</h2>
        <span className="approvals-section-count">{packets.length}</span>
      </div>
      <ul className="approvals-email-list">
        {grouped.map((packet) => {
          const sending = queuedSend.isSending(packet.id);
          const isBusy = Boolean(busy[packet.id]) || sending;
          const action = sending ? "approve_send" : busy[packet.id];
          const err = error[packet.id];
          const hasPlaceholder = hasUnresolvedPlaceholder(packet.draft.bodyPreview);
          const detectedName = detectGreetingName(packet.draft.bodyPreview);
          const nameValue = nameEdits[packet.id] ?? detectedName;
          const nameDirty = nameEdits[packet.id] !== undefined && nameEdits[packet.id].trim() !== detectedName;
          return (
            <li key={packet.id} className="om-card approvals-email-card">
              <div className="approvals-email-card-head">
                <div className="approvals-email-card-meta">
                  <StatusBadge status={packet.triageQueue} />
                  <span className="approvals-email-card-from">{packet.fromEmail}</span>
                  <span className="approvals-email-card-when">· {formatRelative(packet.receivedAt, locale)}</span>
                  {packet.triagePriority === "high" ? <StatusBadge status="high" /> : null}
                </div>
                <div className="approvals-email-card-subject">
                  <h3>{packet.subject}</h3>
                  <p>{packet.summary}</p>
                </div>
                {packet.draft.staleReason ? (
                  <div className="approvals-email-stale">
                    <strong>{t("stale_label")}</strong>
                    <span>{staleReasonLabel[packet.draft.staleReason]}</span>
                  </div>
                ) : (
                  <div className="approvals-email-prep">
                    {t("prepared_label")} {formatRelative(packet.draft.preparedAt, locale)}
                    {packet.draft.revisionCount > 1 ? ` · ${packet.draft.revisionCount} ${t("versions")}` : null}
                  </div>
                )}
              </div>

              <details
                className="approvals-email-draft-preview"
                open={expanded[packet.id]?.draft ?? false}
                onToggle={(event) => {
                  const open = (event.target as HTMLDetailsElement).open;
                  setExpanded((current) => ({
                    ...current,
                    [packet.id]: { ...current[packet.id], draft: open }
                  }));
                }}
              >
                <summary>{t("view_draft")}</summary>
                <pre className="approvals-email-draft-body">{packet.draft.bodyPreview}</pre>
              </details>

              {packet.draft.revisionCount > 1 ? (
                <details
                  className="approvals-email-revisions"
                  open={expanded[packet.id]?.history ?? false}
                  onToggle={(event) => {
                    const open = (event.target as HTMLDetailsElement).open;
                    setExpanded((current) => ({
                      ...current,
                      [packet.id]: { ...current[packet.id], history: open }
                    }));
                  }}
                >
                  <summary>{t("history_count", { count: packet.draft.revisionCount - 1 })}</summary>
                  <RevisionList packet={packet} locale={locale} />
                </details>
              ) : null}

              {packet.siblingPacketIds.length > 0 && (
                <p className="approvals-email-siblings">
                  <span>{t("siblings_label")}</span>
                  {packet.siblingPacketIds.map((id, index) => (
                    <button
                      key={id}
                      type="button"
                      className="om-button om-button-secondary om-button-small approvals-email-sibling"
                      onClick={() => onSiblingNavigate?.(id)}
                    >
                      {t("sibling_link", { index: index + 1 })}
                    </button>
                  ))}
                </p>
              )}

              {packet.actionItems.length > 0 && (
                <ul className="approvals-email-actions-suggestions">
                  {packet.actionItems.slice(0, 3).map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              )}

              {err ? <p className="approvals-email-error" role="alert">{err}</p> : null}
              {hasPlaceholder ? (
                <p className="approvals-email-error" role="alert">{t("placeholder_warning")}</p>
              ) : null}

              <div className="approvals-email-recipient">
                <span className="approvals-email-recipient-label">{t("recipient_label")} {packet.fromEmail}</span>
                <input
                  type="text"
                  className="approvals-email-recipient-input"
                  value={nameValue}
                  placeholder={t("recipient_name_placeholder")}
                  aria-label={t("recipient_name_placeholder")}
                  disabled={isBusy}
                  onChange={(event) =>
                    setNameEdits((current) => ({ ...current, [packet.id]: event.target.value }))
                  }
                />
                {packet.draft.replyLanguage ? (
                  <span className="approvals-email-recipient-lang">
                    {LANGUAGE_LABELS[packet.draft.replyLanguage] ?? packet.draft.replyLanguage}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="om-button om-button-secondary om-button-small"
                  disabled={isBusy || !nameDirty || !nameValue.trim()}
                  onClick={() => void run(packet, "save_name", nameValue.trim())}
                >
                  {action === "save_name" ? t("saving_name") : t("save_name")}
                </button>
              </div>

              <div className="approvals-email-card-actions">
                <button
                  type="button"
                  className="om-button om-button-primary"
                  disabled={isBusy || hasPlaceholder}
                  title={hasPlaceholder ? t("placeholder_warning") : undefined}
                  onClick={() => void run(packet, "approve_send")}
                >
                  {action === "approve_send" ? t("sending") : t("approve_send")}
                </button>
                <button
                  type="button"
                  className="om-button om-button-secondary"
                  disabled={isBusy}
                  onClick={() => void run(packet, "revise")}
                >
                  {action === "revise" ? t("regenerating") : t("revise")}
                </button>
                <button
                  type="button"
                  className="om-button om-button-secondary"
                  disabled={isBusy}
                  onClick={() => void run(packet, "reject")}
                >
                  {action === "reject" ? t("rejecting") : t("reject")}
                </button>
                <button
                  type="button"
                  className="om-button om-button-link"
                  disabled={isBusy}
                  onClick={() => onOpenMessage?.(packet.messageId)}
                >
                  {t("open_inbox")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RevisionList({ packet, locale }: { packet: EmailReplyPacket; locale: string }) {
  const { mailDrafts } = useProductTransport();
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (fetched || packet.draft.revisionCount <= 1) return;
    let cancelled = false;
    setLoading(true);
    mailDrafts.listDraftRevisions(packet.id)
      .then((revisions) => {
        if (cancelled) return;
        setRevisions(revisions);
        setFetched(true);
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [packet.id, packet.draft.revisionCount, fetched, mailDrafts]);

  if (loading) return <p className="approvals-email-revisions-loading">Loading history…</p>;
  if (error) return <p className="approvals-email-revisions-error" role="alert">{error}</p>;
  // The latest revision is already shown in "View prepared reply"; list only prior versions.
  const priorRevisions = revisions.filter((revision) => revision.revision < packet.draft.revisionCount);
  if (priorRevisions.length === 0) {
    return <p className="approvals-email-revisions-empty">No prior versions yet.</p>;
  }
  return (
    <ol className="approvals-email-revisions-list">
      {priorRevisions.map((revision) => (
        <li key={revision.revision}>
          <header>
            <strong>#v{revision.revision}</strong>
            <span>{reasonText(revision.reason, locale)}</span>
            <span>{formatRelative(revision.createdAt, locale)}</span>
          </header>
          <pre>{revision.body}</pre>
        </li>
      ))}
    </ol>
  );
}