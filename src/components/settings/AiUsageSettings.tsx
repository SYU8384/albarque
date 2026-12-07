"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { useProductTransport } from "@/lib/product-transport/context";
import type { UsageSummary, UsageTask } from "@/lib/ai-usage";

const PERIODS = [7, 30, 90] as const;
const KNOWN_KINDS = new Set([
  "chat_run", "agent_background_task", "email_triage", "email_work_extraction", "email_label_policy", "email_draft",
  "email_summary", "updates_assessment", "calendar_intake", "calendar_review", "memory_job", "project_ai", "planning",
  "notes_assist", "today_focus", "outreach", "feedback_analysis",
]);

/** Settings > AI usage: what the assistant's work used, task by task. */
export function AiUsageSettings() {
  const { app } = useProductTransport();
  const t = useTranslations("settings.usage");
  const locale = useLocale();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(false);
    try {
      const response = await app.usage.summary(days, { signal });
      const payload = await response.json().catch(() => ({})) as { usage?: UsageSummary };
      if (!response.ok || !payload.usage) throw new Error("unavailable");
      if (!signal?.aborted) setUsage(payload.usage);
    } catch {
      if (!signal?.aborted) setError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [app, days]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const format = useMemo(() => {
    const tokens = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
    const whole = new Intl.NumberFormat(locale);
    const usd = (value: number) => new Intl.NumberFormat(locale, {
      style: "currency", currency: "USD",
      minimumFractionDigits: 2, maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2,
    }).format(value);
    const when = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
    return { tokens: (value: number) => tokens.format(value), whole: (value: number) => whole.format(value), usd, when: (iso: string) => when.format(new Date(iso)), day: (date: string) => day.format(new Date(`${date}T00:00:00Z`)) };
  }, [locale]);

  const kind = (task: UsageTask) => KNOWN_KINDS.has(task.kind) ? t(`kinds.${task.kind}`) : t("kinds.other");
  const cost = (value: number, unpriced: number, calls: number) =>
    unpriced > 0 && unpriced === calls ? t("noPrice") : `${format.usd(value)}${unpriced > 0 ? "*" : ""}`;
  const peak = Math.max(1, ...(usage?.daily ?? []).map((entry) => entry.tokens));
  const hasUnpriced = (usage?.totals.unpricedCalls ?? 0) > 0;

  return (
    <div className="om-usage">
      <h2 className="om-section-title">{t("title")}</h2>
      <p className="om-hint">{t("description")}</p>

      <div className="om-usage-toolbar">
        <div className="om-segmented" role="group" aria-label={t("period")}>
          {PERIODS.map((value) => (
            <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>
              {t("lastDays", { days: value })}
            </button>
          ))}
        </div>
        <button type="button" className="om-button om-button-secondary" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={14} aria-hidden="true" />{t("refresh")}
        </button>
      </div>

      {error ? <p className="om-hint" role="alert">{t("loadError")}</p> : null}
      {!usage && loading ? <p className="om-hint" role="status">{t("loading")}</p> : null}

      {usage ? (
        <>
          <div className="om-usage-stats" aria-busy={loading}>
            <div className="om-usage-stat">
              <span className="om-usage-stat-label">{t("estimatedCost")}</span>
              <strong className="om-usage-stat-value">{format.usd(usage.totals.costUsd)}{hasUnpriced ? "*" : ""}</strong>
            </div>
            <div className="om-usage-stat">
              <span className="om-usage-stat-label">{t("tokens")}</span>
              <strong className="om-usage-stat-value">{format.tokens(usage.totals.inputTokens + usage.totals.outputTokens)}</strong>
              <span className="om-usage-stat-note">{t("inOut", { input: format.tokens(usage.totals.inputTokens), output: format.tokens(usage.totals.outputTokens) })}</span>
            </div>
            <div className="om-usage-stat">
              <span className="om-usage-stat-label">{t("calls")}</span>
              <strong className="om-usage-stat-value">{format.whole(usage.totals.calls)}</strong>
              {usage.totals.failedCalls > 0 ? <span className="om-usage-stat-note">{t("failedCalls", { count: usage.totals.failedCalls })}</span> : null}
            </div>
            <div className="om-usage-stat">
              <span className="om-usage-stat-label">{t("tasks")}</span>
              <strong className="om-usage-stat-value">{format.whole(usage.tasks.length)}</strong>
            </div>
          </div>

          {usage.totals.calls === 0 ? (
            <div className="om-card om-usage-empty"><p className="om-hint">{t("empty")}</p></div>
          ) : (
            <>
              <section className="om-card" aria-labelledby="usage-daily-title">
                <h3 id="usage-daily-title" className="om-card-title">{t("daily")}</h3>
                <div className="om-usage-chart" role="list">
                  {usage.daily.map((entry) => {
                    const label = t("dayBar", { date: format.day(entry.date), tokens: format.tokens(entry.tokens), cost: format.usd(entry.costUsd) });
                    return (
                      <div key={entry.date} className="om-usage-bar" role="listitem" aria-label={label} title={label}>
                        <span style={{ blockSize: `${Math.max(2, Math.round((entry.tokens / peak) * 100))}%` }} />
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="om-card" aria-labelledby="usage-models-title">
                <h3 id="usage-models-title" className="om-card-title">{t("byModel")}</h3>
                <div className="om-usage-table-wrap">
                  <table className="om-usage-table">
                    <thead><tr><th scope="col">{t("model")}</th><th scope="col">{t("calls")}</th><th scope="col">{t("tokensIn")}</th><th scope="col">{t("tokensOut")}</th><th scope="col">{t("cost")}</th></tr></thead>
                    <tbody>
                      {usage.models.map((model) => (
                        <tr key={`${model.provider}:${model.model}`}>
                          <td><span className="om-usage-model">{model.model}</span>{model.provider ? <span className="om-usage-sub">{model.provider}</span> : null}</td>
                          <td>{format.whole(model.calls)}</td>
                          <td>{format.tokens(model.inputTokens)}</td>
                          <td>{format.tokens(model.outputTokens)}</td>
                          <td>{cost(model.costUsd, model.unpricedCalls, model.calls)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="om-card" aria-labelledby="usage-tasks-title">
                <h3 id="usage-tasks-title" className="om-card-title">{t("byTask")}</h3>
                <p className="om-hint">{t("byTaskHint")}</p>
                <div className="om-usage-table-wrap">
                  <table className="om-usage-table">
                    <thead><tr><th scope="col">{t("task")}</th><th scope="col">{t("when")}</th><th scope="col">{t("calls")}</th><th scope="col">{t("tokensIn")}</th><th scope="col">{t("tokensOut")}</th><th scope="col">{t("cost")}</th></tr></thead>
                    <tbody>
                      {usage.tasks.map((task) => (
                        <tr key={task.id}>
                          <td><span className="om-usage-model">{kind(task)}</span><span className="om-usage-sub">{task.models.join(", ")}</span></td>
                          <td>{format.when(task.endedAt)}</td>
                          <td>{format.whole(task.calls)}{task.failedCalls > 0 ? <span className="om-usage-sub">{t("failedCalls", { count: task.failedCalls })}</span> : null}</td>
                          <td>{format.tokens(task.inputTokens)}</td>
                          <td>{format.tokens(task.outputTokens)}</td>
                          <td>{cost(task.costUsd, task.unpricedCalls, task.calls)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
          <p className="om-hint om-usage-footnote">{hasUnpriced ? `${t("unpricedNote")} ` : ""}{t("priceNote")}{usage.truncated ? ` ${t("truncated")}` : ""}</p>
        </>
      ) : null}
    </div>
  );
}
