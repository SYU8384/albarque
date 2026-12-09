"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { mailStatusFor, patchForMailStatus } from "@/lib/triage-decision";
import type { EmailTriagePatch, EmailTriageQueue, EmailTriageV2, MailStatus } from "@/lib/types";

type EmailNextStep = Extract<EmailTriageQueue, "needs_reply" | "to_do">;

const mailStatuses: MailStatus[] = ["suggestions", "important", "fyi", "done", "spam", "trash"];

export function MailStatusControls({ triage, onChange }: {
  triage: EmailTriageV2;
  onChange: (patch: EmailTriagePatch) => Promise<void>;
}) {
  const t = useTranslations("inbox.classification");
  const [nextStep, setNextStep] = useState<EmailNextStep>(triage.queue === "needs_reply" ? "needs_reply" : "to_do");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (triage.queue === "needs_reply" || triage.queue === "to_do") setNextStep(triage.queue);
  }, [triage.queue]);
  const mailStatus = triage.queue === "waiting" && triage.disposition === "inbox" ? "fyi" : mailStatusFor(triage);
  async function save(patch: EmailTriagePatch) {
    setBusy(true); setError(false);
    try { await onChange(patch); } catch { setError(true); } finally { setBusy(false); }
  }
  return <>
    <label>
      <span>{t("workflow")}</span>
      <select aria-label={t("workflow")} value={mailStatus} disabled={busy} onChange={event => void save(selectMailStatus(event.target.value as MailStatus, nextStep))}>
        {mailStatuses.map(value => <option key={value} value={value}>{t(`workflows.${value}`)}</option>)}
      </select>
      <small className="quiet">{t(`descriptions.${mailStatus}`)}</small>
    </label>
    {mailStatus === "suggestions" ? <label>
      <span>{t("nextStep")}</span>
      <select aria-label={t("nextStep")} value={nextStep} disabled={busy} onChange={event => void save({ queue: event.target.value as EmailNextStep })}>
        <option value="needs_reply">{t("replyNeeded")}</option>
        <option value="to_do">{t("actionNeeded")}</option>
      </select>
      <small className="quiet">{t(nextStep === "needs_reply" ? "replyDescription" : "actionDescription")}</small>
    </label> : null}
    {error ? <p role="alert">{t("saveFailed")}</p> : null}
  </>;
}

export function EmailClassificationReview({ triage, onReanalyze }: {
  triage: EmailTriageV2;
  onReanalyze: () => Promise<void>;
}) {
  const t = useTranslations("inbox.classification");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const state = triage.reviewState ?? (triage.source === "agent" ? "completed" : triage.source === "user" ? "edited" : "initial");
  const technicalReason = /deterministic|fallback|LLM_BLOCKED|LLM_UNCERTAIN|Runtime returned no email triage/i.test(triage.reason);
  async function reanalyze() {
    setBusy(true); setError(false);
    try { await onReanalyze(); } catch { setError(true); } finally { setBusy(false); }
  }
  return <section className="om-detail-section om-classification-review">
    <h3>{t("heading")}</h3>
    <p role="status">{t(`states.${state}`)}</p>
    <p>{technicalReason ? t("initialReason") : triage.reason}</p>
    {state === "delayed" ? <p className="quiet">{t("delayedReason")}</p> : null}
    {triage.policyGuardReason ? <p className="quiet">{triage.policyGuardReason}</p> : null}
    {triage.trashGuarded ? <p className="quiet">{t("trashGuarded")}</p> : null}
    {triage.ruleExcluded ? <p className="quiet">{t("ruleExcluded", { from: t(`workflows.${triage.ruleExcluded.from}`), to: t(`workflows.${triage.ruleExcluded.to}`) })}</p> : null}
    <button type="button" className="om-button om-button-secondary" disabled={busy} onClick={() => void reanalyze()}>{t(busy ? "reanalyzing" : "reanalyze")}</button>
    <p className="quiet">{t("preserveEdits")}</p>
    {error ? <p role="alert">{t("reviewFailed")}</p> : null}
  </section>;
}

function selectMailStatus(status: MailStatus, nextStep: EmailNextStep): EmailTriagePatch {
  return status === "suggestions" ? patchForMailStatus("suggestions", nextStep) : patchForMailStatus(status);
}
