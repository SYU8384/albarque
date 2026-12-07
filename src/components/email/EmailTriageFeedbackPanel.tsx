"use client";

import { bodyOf } from "@/lib/api/outcome";
import { useProductTransport } from "@/lib/product-transport/context";
import { Check, MessageSquareText, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EmailTriageFeedback, EmailTriageFeedbackSnapshot, EmailTriageV2 } from "@/lib/types";

export function EmailTriageFeedbackPanel({ messageId, triage }: { messageId: string; triage: EmailTriageV2 }) {
  const { emailTools } = useProductTransport();
  const t = useTranslations("route.email.triageFeedback");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState<EmailTriageFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initial = useRef<EmailTriageFeedbackSnapshot>(snapshot(triage));
  const current = useMemo(() => snapshot(triage), [triage]);

  useEffect(() => { initial.current = snapshot(triage); setFeedback(null); setReason(""); setError(""); }, [messageId]);

  async function submit() {
    setBusy(true); setError("");
    try {
      const response = await emailTools.triageFeedback.submit(messageId, { reason: reason.trim(), before: initial.current, after: current, clientRequestId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()) });
      const body = bodyOf(response);
      if (!response.ok || !body.feedback) throw new Error(body.error ?? t("saveFailed"));
      setFeedback(body.feedback);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : t("saveFailed")); }
    finally { setBusy(false); }
  }

  async function decide(action: "approve" | "dismiss") {
    if (!feedback) return;
    setBusy(true); setError("");
    try {
      const response = await emailTools.triageFeedback.decide(messageId, feedback.id, action);
      const body = bodyOf(response);
      if (!response.ok || !body.feedback) throw new Error(body.error ?? t("updateFailed"));
      setFeedback(body.feedback);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : t("updateFailed")); }
    finally { setBusy(false); }
  }

  return <div className="om-label-refinement">
    <button type="button" className="om-button om-button-secondary" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <MessageSquareText size={15} /> {t("trigger")}
    </button>
    {open ? <div className="om-label-refinement-composer">
      <p className="om-hint">{t("hintIntro")}</p>
      <label className="om-field">
        <span className="om-label">{t("reasonLabel")}</span>
        <textarea className="om-input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("reasonPlaceholder")} />
      </label>
      <button type="button" className="om-button om-button-primary" disabled={busy || reason.trim().length < 3 || same(initial.current, current)} onClick={() => void submit()}>
        {busy ? t("submittingButton") : t("submitButton")}
      </button>
    </div> : null}
    {feedback?.status === "ready" && feedback.proposal ? <section className="om-rule-proposal" aria-label={t("proposalAriaLabel")}>
      <strong>{t("proposalTitle")}</strong>
      <p>{feedback.proposal.summary}</p>
      <ul>{feedback.proposal.groups.flatMap((group, index) => group.conditions.map((condition) => <li key={index + ":" + condition.matchType + ":" + condition.matchValue}>{condition.matchType.replaceAll("_", " ")}: {condition.matchValue}</li>))}</ul>
      {feedback.proposal.warnings.length > 0 ? <div className="om-banner om-banner-warning">{feedback.proposal.warnings.join(" ")}</div> : null}
      <p className="om-hint">{t("futureHint")}</p>
      <div className="om-actions-row">
        <button type="button" className="om-button om-button-primary" disabled={busy} onClick={() => void decide("approve")}><Check size={15} /> {t("applyButton")}</button>
        <button type="button" className="om-button om-button-secondary" disabled={busy} onClick={() => void decide("dismiss")}><X size={15} /> {t("dismissButton")}</button>
      </div>
    </section> : null}
    {feedback?.status === "approved" ? <p className="om-hint">{t("approvedHint")}</p> : null}
    {feedback?.status === "dismissed" ? <p className="om-hint">{t("dismissedHint")}</p> : null}
    {feedback?.status === "failed" ? <div className="om-banner om-banner-warning">{feedback.error ?? t("failedDefault")}</div> : null}
    {error ? <div className="om-banner om-banner-warning" role="alert">{error}</div> : null}
  </div>;
}

function snapshot(triage: EmailTriageV2): EmailTriageFeedbackSnapshot {
  return { queue: triage.queue, priority: triage.priority, disposition: triage.disposition, flags: [...triage.flags], ...(triage.dueAt ? { dueAt: triage.dueAt } : {}) };
}
function same(left: EmailTriageFeedbackSnapshot, right: EmailTriageFeedbackSnapshot) {
  return left.queue === right.queue && left.priority === right.priority && left.disposition === right.disposition && left.dueAt === right.dueAt && left.flags.join(",") === right.flags.join(",");
}
