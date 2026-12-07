"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { formatRelativeDate } from "@/components/manager-desk/helpers";
import { Banner } from "@/components/primitives/Banner";
import { useOptionalToast } from "@/components/primitives/Toast";
import { badgeStatesForMessage, emailActionBadgeOrder } from "@/lib/email-action-badges";
import type { EmailActionJob, EmailActionType } from "@/lib/server/email-action-jobs";
import { watchDatabaseChanges } from "@/lib/database-changes";
import type { EmailMessageCommand, InboxMessageDetail, RoutedEmailMessage } from "@/lib/types";
import { useManagerWorkspace } from "./ManagerWorkspaceProvider";
import { EmailThreadTimeline } from "./route-surfaces";

type WorkQueueLaneKey = "queue" | "deferred" | "done" | "waiting";

type WorkQueueLanes = Record<WorkQueueLaneKey, RoutedEmailMessage[]>;

const emptyLanes: WorkQueueLanes = { queue: [], deferred: [], done: [], waiting: [] };

export default function WorkQueueSurface() {
  const { mailMessages } = useProductTransport();
  const { mailActionJobs } = useProductTransport();
  const { email } = useProductTransport();
  const t = useTranslations("workQueue");
  const manager = useManagerWorkspace();
  const { toast } = useOptionalToast();
  const [lanes, setLanes] = useState<WorkQueueLanes>(emptyLanes);
  const [jobs, setJobs] = useState<EmailActionJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedActions, setSelectedActions] = useState<Set<EmailActionType>>(new Set());
  const [instructions, setInstructions] = useState("");
  const [runBusy, setRunBusy] = useState(false);
  const [commandBusyId, setCommandBusyId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<InboxMessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [queueMessages, deferredMessages, doneMessages, waitingMessages, activeJobs] = await Promise.all([
        mailMessages.listWorkQueueMessages("active"),
        mailMessages.listWorkQueueMessages("deferred"),
        mailMessages.listWorkQueueMessages("done"),
        mailMessages.listWorkQueueMessages("waiting"),
        mailActionJobs.listEmailActionJobs()
      ]);
      const nextLanes: WorkQueueLanes = {
        queue: queueMessages,
        deferred: deferredMessages,
        done: doneMessages,
        waiting: waitingMessages
      };
      const allIds = Array.from(new Set([
        ...nextLanes.queue,
        ...nextLanes.deferred,
        ...nextLanes.done,
        ...nextLanes.waiting
      ].map((message) => message.id)));
      let nextJobs = activeJobs;
      if (allIds.length > 0) {
        const badgeJobs = await mailActionJobs.listEmailActionJobs(allIds);
        const byId = new Map<string, EmailActionJob>();
        for (const job of [...nextJobs, ...badgeJobs]) {
          byId.set(job.id, job);
        }
        nextJobs = Array.from(byId.values());
      }
      nextJobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLanes(nextLanes);
      setJobs(nextJobs);
      setLoadError(null);
      const visibleIds = new Set(allIds);
      setSelectedIds((current) => {
        const next = new Set([...current].filter((id) => visibleIds.has(id)));
        return next.size === current.size ? current : next;
      });
    } catch (error) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) setLoading(false);
    }
  }, [mailActionJobs, mailMessages]);

  useEffect(() => {
    mountedRef.current = true;
    void loadAll();
    return () => {
      mountedRef.current = false;
    };
  }, [loadAll]);

  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;

    const queueRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void loadAll();
      }, 700);
    };

    const stop = watchDatabaseChanges(`albarque-work-queue-${manager.userId}`, manager.userId, [
      { table: "email_messages", onChange: queueRefresh },
      { table: "email_action_jobs", onChange: queueRefresh }
    ]);

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      stop();
    };
  }, [loadAll, manager.userId]);

  const messageById = useMemo(() => {
    const map = new Map<string, RoutedEmailMessage>();
    for (const lane of [lanes.queue, lanes.deferred, lanes.done, lanes.waiting]) {
      for (const message of lane) map.set(message.id, message);
    }
    return map;
  }, [lanes]);

  const jobsByMessageId = useMemo(() => {
    const map = new Map<string, EmailActionJob[]>();
    for (const job of jobs) {
      const existing = map.get(job.messageId) ?? [];
      existing.push(job);
      map.set(job.messageId, existing);
    }
    return map;
  }, [jobs]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.status === "queued" || job.status === "running"),
    [jobs]
  );

  function toggleSelected(messageId: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(messageId);
      else next.delete(messageId);
      return next;
    });
  }

  function toggleAction(action: EmailActionType) {
    setSelectedActions((current) => {
      const next = new Set(current);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return next;
    });
  }

  async function runActions(messageIds: string[]) {
    const actions = emailActionBadgeOrder.filter((action) => selectedActions.has(action));
    if (messageIds.length === 0 || runBusy) return;
    if (actions.length === 0) {
      toast({ tone: "warning", body: t("status.selectAction"), durationMs: 3500 });
      return;
    }
    setRunBusy(true);
    try {
      const payload = await mailActionJobs.createEmailActionJobs({
        messageIds,
        actions,
        instructions: instructions.trim() || undefined
      });
      toast({
        tone: "success",
        body: t("status.runStarted", { count: payload.jobs?.length ?? messageIds.length * actions.length }),
        durationMs: 3500
      });
      setSelectedIds(new Set());
      await loadAll();
    } catch (error) {
      toast({
        tone: "error",
        body: error instanceof Error ? error.message : t("status.runError"),
        durationMs: 5000
      });
    } finally {
      setRunBusy(false);
    }
  }

  async function runLaneCommand(message: RoutedEmailMessage, command: EmailMessageCommand) {
    if (commandBusyId) return;
    setCommandBusyId(message.id);
    try {
      await mailMessages.runEmailMessageCommand(message.id, command, message.triage.updatedAt);
      toast({ tone: "success", body: t("status.commandDone"), durationMs: 3500 });
      if (command === "remove_from_work_queue") {
        setSelectedIds((current) => {
          if (!current.has(message.id)) return current;
          const next = new Set(current);
          next.delete(message.id);
          return next;
        });
      }
      await loadAll();
    } catch (error) {
      toast({
        tone: "error",
        body: error instanceof Error ? error.message : t("status.commandError"),
        durationMs: 5000
      });
    } finally {
      setCommandBusyId(null);
    }
  }

  async function openDetail(messageId: string) {
    setDetailId(messageId);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const messageDetail = await email.message(messageId, {
        request: "Request failed.",
        missingMessage: t("detail.loadError")
      });
      setDetail(messageDetail);
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : t("detail.loadError"));
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
  }

  function laneControlsFor(lane: WorkQueueLaneKey): Array<{ command: EmailMessageCommand; label: string }> {
    const controls: Array<{ command: EmailMessageCommand; label: string }> = [];
    if (lane === "queue" || lane === "waiting") {
      controls.push({ command: "defer_work_queue", label: t("card.defer") });
    }
    if (lane === "deferred") {
      controls.push({ command: "reactivate_work_queue", label: t("card.reactivate") });
    }
    if (lane === "done") {
      controls.push({ command: "add_to_work_queue", label: t("card.reAdd") });
    } else {
      controls.push({ command: "complete_work_queue", label: t("card.markDone") });
    }
    controls.push({ command: "remove_from_work_queue", label: t("card.remove") });
    return controls;
  }

  function renderEmailCard(lane: WorkQueueLaneKey, message: RoutedEmailMessage) {
    const subject = message.subject || "(no subject)";
    const states = badgeStatesForMessage(message.triage, jobsByMessageId.get(message.id) ?? []);
    const selected = selectedIds.has(message.id);
    return (
      <article className="om-work-queue-card" data-selected={selected ? "true" : "false"} key={message.id}>
        <div className="om-work-queue-card-head">
          <input
            type="checkbox"
            aria-label={t("card.select", { subject })}
            checked={selected}
            onChange={(event) => toggleSelected(message.id, event.target.checked)}
          />
          <button
            type="button"
            className="om-work-queue-card-open"
            aria-label={t("card.open", { subject })}
            onClick={() => void openDetail(message.id)}
          >
            <small>{message.sender} · {formatRelativeDate(message.receivedAt)}</small>
            <strong>{subject}</strong>
          </button>
        </div>
        {message.cardPreview || message.preview ? <p className="quiet">{message.cardPreview || message.preview}</p> : null}
        <div className="om-work-queue-badges">
          {emailActionBadgeOrder.map((action) => (
            <span
              key={action}
              className={`om-action-badge om-action-badge--${states[action]}`}
              title={`${t(`actions.${action}`)}: ${t(`badgeState.${states[action]}`)}`}
              aria-label={`${t(`actions.${action}`)}: ${t(`badgeState.${states[action]}`)}`}
            />
          ))}
        </div>
        <div className="om-work-queue-card-actions">
          {laneControlsFor(lane).map((control) => (
            <button
              key={control.command}
              type="button"
              className="om-button om-button-secondary om-email-card-action"
              disabled={commandBusyId === message.id}
              onClick={() => void runLaneCommand(message, control.command)}
            >
              {control.label}
            </button>
          ))}
        </div>
      </article>
    );
  }

  function renderLane(lane: WorkQueueLaneKey, messages: RoutedEmailMessage[]) {
    return (
      <section className={`om-work-queue-lane om-work-queue-lane-${lane}`} aria-label={t(`lanes.${lane}`)}>
        <div className="om-work-queue-lane-header">
          <h2>{t(`lanes.${lane}`)}</h2>
          <span className="om-work-queue-lane-count">{messages.length}</span>
        </div>
        <div className="om-work-queue-cards">
          {messages.map((message) => renderEmailCard(lane, message))}
          {messages.length === 0 ? <p className="om-work-queue-empty">{t(`empty.${lane}`)}</p> : null}
        </div>
      </section>
    );
  }

  function renderActionBar(messageIds: string[]) {
    return (
      <div className="om-work-queue-action-bar" role="toolbar" aria-label={t("lanes.queue")}>
        <span className="quiet">{t("actionBar.selected", { count: messageIds.length })}</span>
        {emailActionBadgeOrder.map((action) => (
          <button
            key={action}
            type="button"
            className={selectedActions.has(action) ? "om-button om-button-primary" : "om-button om-button-secondary"}
            aria-pressed={selectedActions.has(action)}
            disabled={runBusy}
            onClick={() => toggleAction(action)}
          >
            {t(`actions.${action}`)}
          </button>
        ))}
        <input
          type="text"
          className="om-work-queue-instructions"
          placeholder={t("actionBar.instructionsPlaceholder")}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
        <button
          type="button"
          className="om-button om-button-primary"
          disabled={runBusy || messageIds.length === 0 || selectedActions.size === 0}
          onClick={() => void runActions(messageIds)}
        >
          {runBusy ? t("actionBar.running") : t("actionBar.run")}
        </button>
      </div>
    );
  }

  const selectedVisibleIds = [...selectedIds].filter((id) => messageById.has(id));
  const detailTriage = detail?.triage;

  return (
    <>
      {loadError ? <Banner tone="warning">{t("status.loadError")}</Banner> : null}
      <div className="om-work-queue-grid">
        {renderLane("queue", lanes.queue)}
        <section className="om-work-queue-lane om-work-queue-lane-processing" aria-label={t("lanes.processing")}>
          <div className="om-work-queue-lane-header">
            <h2>{t("lanes.processing")}</h2>
            <span className="om-work-queue-lane-count">{activeJobs.length}</span>
          </div>
          <div className="om-work-queue-cards">
            {activeJobs.map((job) => {
              const message = messageById.get(job.messageId);
              return (
                <article className="om-work-queue-card" key={job.id}>
                  <strong>{t(`actions.${job.actionType}`)}</strong>
                  <small className="quiet">
                    {message ? `${message.sender} · ${message.subject || "(no subject)"}` : job.messageId}
                  </small>
                  <span className="om-work-queue-job-status">{t(`jobStatus.${job.status}`)}</span>
                </article>
              );
            })}
            {activeJobs.length === 0 ? <p className="om-work-queue-empty">{t("empty.processing")}</p> : null}
          </div>
        </section>
        {renderLane("waiting", lanes.waiting)}
        {renderLane("deferred", lanes.deferred)}
        {renderLane("done", lanes.done)}
      </div>
      {selectedVisibleIds.length > 0 ? renderActionBar(selectedVisibleIds) : null}
      {detailId ? (
        <>
          <div className="om-sheet-overlay" aria-hidden="true" onClick={closeDetail} />
          <aside className="om-sheet om-message-detail-sheet" role="dialog" aria-modal="true" aria-label={detail?.subject || "(no subject)"}>
            <div className="om-sheet-header">
              <div>
                <h2>{detail?.subject || "(no subject)"}</h2>
                {detail ? <p className="quiet">{detail.sender} · {formatRelativeDate(detail.receivedAt)}</p> : null}
              </div>
              <button type="button" className="om-icon-button" aria-label={t("detail.close")} onClick={closeDetail}>
                <X size={16} />
              </button>
            </div>
            <div className="om-sheet-body om-message-detail-body">
              {detailLoading ? <p className="quiet">{t("detail.loading")}</p> : null}
              {detailError ? <Banner tone="warning">{detailError}</Banner> : null}
              {detailTriage ? (
                <dl className="om-work-queue-triage">
                  <dt>{t("detail.triageReason")}</dt>
                  <dd>{detailTriage.reason}</dd>
                  <dt>{t("detail.priority")}</dt>
                  <dd>{detailTriage.priority}</dd>
                  {detail?.recommendedAction && detail.recommendedAction !== "none" ? (
                    <>
                      <dt>{t("detail.recommendedAction")}</dt>
                      <dd>{detail.recommendedAction.replaceAll("_", " ")}</dd>
                    </>
                  ) : null}
                </dl>
              ) : null}
              {detail ? <EmailThreadTimeline items={detail.thread ?? []} /> : null}
              {renderActionBar([detailId])}
            </div>
          </aside>
        </>
      ) : null}
    </>
  );
}
