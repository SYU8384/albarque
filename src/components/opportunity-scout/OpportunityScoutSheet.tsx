"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import type { AppTransport } from "@/lib/app-client";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Search, ShieldCheck, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { OutreachCandidate, OutreachRun, StructuredOutreachBrief } from "@/lib/opportunity-scout";
import type { Workspace } from "@/lib/types";
import { useManagerWorkspace } from "@/components/manager-workspace/ManagerWorkspaceProvider";

type Brief = StructuredOutreachBrief & { id: string; version: number; createdAt: string; updatedAt: string };
type EditableBrief = Omit<Brief, "collaborationTypes" | "topics" | "channels" | "deliverables" | "compensationTypes" | "exclusions" | "preferences"> & {
  collaborationTypes: string;
  topics: string;
  channels: string;
  deliverables: string;
  compensationTypes: string;
  exclusions: string;
  preferences: string;
};

export function OpportunityScoutLauncher() {
  const { app } = useProductTransport();
  const t = useTranslations("opportunityScout");
  const [availability, setAvailability] = useState<"loading" | "ready" | "preparing">("loading");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    app.outreach.availability()
      .then((response) => response.ok ? response.json() : { ready: false })
      .then((payload: { ready?: boolean }) => { if (mounted) setAvailability(payload.ready === true ? "ready" : "preparing"); })
      .catch(() => { if (mounted) setAvailability("preparing"); });
    return () => { mounted = false; };
  }, [app]);

  const ready = availability === "ready";
  return (
    <>
      <div className="om-opportunity-scout-launcher">
        <button type="button" className="om-button om-button-primary" disabled={!ready} onClick={() => setOpen(true)}>
          <Search size={16} aria-hidden="true" /> {t("launcher")}
        </button>
        {!ready ? <p className="quiet" role="status">{availability === "loading" ? t("loading") : t("preparing")}</p> : null}
      </div>
      {open ? <OpportunityScoutSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function OpportunityScoutSheet({ onClose }: { onClose: () => void }) {
  const { app } = useProductTransport();
  const t = useTranslations("opportunityScout");
  const locale = useLocale();
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);
  const manager = useManagerWorkspace();
  const router = useRouter();
  const [brief, setBrief] = useState<EditableBrief | null>(null);
  const [rawRequest, setRawRequest] = useState("");
  const [run, setRun] = useState<OutreachRun | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [jurisdiction, setJurisdiction] = useState<Record<string, { code: string; sourceUrl: string }>>({});

  useEffect(() => {
    let mounted = true;
    setBusy("loading");
    app.outreach.briefs.list()
      .then(async (response) => {
        const payload = await response.json().catch(() => ({})) as { briefs?: Brief[]; error?: string };
        if (!response.ok) throw new Error(payload.error ?? t("loadError"));
        if (mounted && payload.briefs?.[0]) {
          setBrief(toEditable(payload.briefs[0]));
          setRawRequest(payload.briefs[0].rawRequest);
        }
      })
      .catch((loadError) => { if (mounted) setError(loadError instanceof Error ? loadError.message : String(loadError)); })
      .finally(() => { if (mounted) setBusy(null); });
    return () => { mounted = false; };
  }, [t, app]);

  useEffect(() => {
    if (!run || !["queued", "running", "cancel_requested"].includes(run.status)) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const response = await app.outreach.runs.read(run.id);
        const payload = await response.json().catch(() => ({})) as { run?: OutreachRun; error?: string };
        if (!response.ok || !payload.run) throw new Error(payload.error ?? t("refreshError"));
        if (!cancelled) setRun(payload.run);
      } catch (pollError) {
        if (!cancelled) setError(pollError instanceof Error ? pollError.message : String(pollError));
      }
    }, 3000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [run, t, app]);

  const ready = useMemo(() => run?.candidates.filter((candidate) => candidate.contactReadiness === "outreach_ready" && candidate.status !== "rejected") ?? [], [run]);
  const discoveries = useMemo(() => run?.candidates.filter((candidate) => candidate.contactReadiness !== "outreach_ready" && candidate.status !== "rejected") ?? [], [run]);

  async function structureBrief() {
    if (!rawRequest.trim()) return setError(t("describeRequired"));
    setBusy("structuring"); setError(null); setNotice(null);
    try {
      const response = await app.outreach.briefs.create({ rawRequest });
      const payload = await response.json().catch(() => ({})) as { brief?: Brief; error?: string };
      if (!response.ok || !payload.brief) throw new Error(payload.error ?? t("structureError"));
      setBrief(toEditable(payload.brief));
      setNotice(payload.brief.structuringStatus === "needs_review" ? t("noticeNeedsReview") : t("noticeStructured"));
    } catch (structureError) {
      setError(structureError instanceof Error ? structureError.message : String(structureError));
    } finally { setBusy(null); }
  }

  async function startResearch() {
    if (!brief) return;
    setBusy("starting"); setError(null); setNotice(null);
    try {
      const updateResponse = await app.outreach.briefs.update(brief.id, fromEditable(brief, rawRequest));
      const updated = await updateResponse.json().catch(() => ({})) as { brief?: Brief; error?: string };
      if (!updateResponse.ok || !updated.brief) throw new Error(updated.error ?? t("saveError"));
      setBrief(toEditable(updated.brief));
      const response = await app.outreach.runs.start({ briefId: updated.brief.id }, crypto.randomUUID());
      const payload = await response.json().catch(() => ({})) as { run?: OutreachRun; error?: string };
      if (response.status !== 202 || !payload.run) throw new Error(payload.error ?? t("startError"));
      setRun(payload.run);
      setNotice(t("noticeStarted"));
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : String(startError));
    } finally { setBusy(null); }
  }

  async function cancelRun() {
    if (!run) return;
    setBusy("cancel"); setError(null);
    try {
      const response = await app.outreach.runs.cancel(run.id);
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? t("cancelError"));
      setRun({ ...run, status: "cancel_requested" });
    } catch (cancelError) { setError(cancelError instanceof Error ? cancelError.message : String(cancelError)); }
    finally { setBusy(null); }
  }

  async function candidateAction(candidate: OutreachCandidate, action: "shortlist" | "reject" | "research" | "draft") {
    setBusy(`${action}:${candidate.id}`); setError(null); setNotice(null);
    try {
      const response = await app.outreach.candidates.act(candidate.id, action, action === "reject" ? { reason: t("rejectReason") } : undefined);
      const payload = await response.json().catch(() => ({})) as { error?: string; draft?: { id: string } };
      if (!response.ok) throw new Error(payload.error ?? t("actionError", { action }));
      if (action === "shortlist") {
        await refreshWorkspace(app, manager.updateWorkspaceState, t);
        setNotice(t("noticeShortlisted", { name: candidate.displayName }));
      } else if (action === "research") {
        setNotice(t("noticeResearch", { name: candidate.displayName }));
      } else if (action === "draft" && payload.draft) {
        onClose();
        router.push("/inbox?mailbox=drafts");
        return;
      }
      await refreshRun(t);
    } catch (actionError) { setError(actionError instanceof Error ? actionError.message : String(actionError)); }
    finally { setBusy(null); }
  }

  async function recordJurisdiction(candidate: OutreachCandidate) {
    const form = jurisdiction[candidate.id] ?? { code: "", sourceUrl: "" };
    if (!form.code.trim()) return setError(t("jurisdictionCodeRequired"));
    setBusy(`jurisdiction:${candidate.id}`); setError(null);
    try {
      const response = await app.outreach.candidates.setJurisdiction(candidate.id, { jurisdictionCode: form.code, status: "established", sourceUrl: form.sourceUrl || null, evidenceNote: t("jurisdictionEvidenceNote") });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? t("jurisdictionError"));
      setNotice(t("noticeJurisdictionSaved"));
    } catch (reviewError) { setError(reviewError instanceof Error ? reviewError.message : String(reviewError)); }
    finally { setBusy(null); }
  }

  async function refreshRun(t: ReturnType<typeof useTranslations>) {
    if (!run) return;
    const response = await app.outreach.runs.read(run.id);
    const payload = await response.json().catch(() => ({})) as { run?: OutreachRun; error?: string };
    if (!response.ok || !payload.run) throw new Error(payload.error ?? t("refreshError"));
    setRun(payload.run);
  }

  return (
    <>
      <div className="om-sheet-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }} />
      <aside className="om-sheet om-opportunity-scout-sheet" role="dialog" aria-modal="true" aria-labelledby="opportunity-scout-title">
        <header className="om-sheet-header">
          <div>
            <div className="om-main-header-eyebrow">{t("eyebrow")}</div>
            <h2 id="opportunity-scout-title">{t("title")}</h2>
          </div>
          <button type="button" className="om-icon-button" aria-label={t("closeLabel")} onClick={onClose}><X size={18} /></button>
        </header>
        <div className="om-sheet-body om-scout-body">
          <div className="om-scout-policy-note"><ShieldCheck size={17} aria-hidden="true" /><span>{t("policyNote")}</span></div>
          {error ? <div className="om-banner om-banner-error" role="alert">{error}</div> : null}
          {notice ? <div className="om-banner om-banner-info">{notice}</div> : null}

          <section className="om-scout-section">
            <div className="om-scout-section-head"><strong>{t("sectionDealTitle")}</strong><small>{t("sectionDealHelp")}</small></div>
            <label className="om-field">
              <span className="om-label">{t("describeLabel")}</span>
              <textarea className="om-textarea" rows={5} value={rawRequest} onChange={(event) => setRawRequest(event.target.value)} placeholder={t("describePlaceholder")} />
            </label>
            <button type="button" className="om-button om-button-secondary" disabled={Boolean(busy)} onClick={() => void structureBrief()}>{busy === "structuring" ? t("preparingBriefButton") : t("reviewBriefButton")}</button>
          </section>

          {brief ? <section className="om-scout-section">
            <div className="om-scout-section-head"><strong>{t("sectionBriefTitle")}</strong><small>{t("sectionBriefHelp")}</small></div>
            <div className="om-scout-grid">
              <ScoutField label={t("fieldLocation")} value={brief.location ?? ""} onChange={(value) => setBrief({ ...brief, location: value || null })} />
              <ScoutField label={t("fieldCollaborationTypes")} value={brief.collaborationTypes} onChange={(value) => setBrief({ ...brief, collaborationTypes: value })} />
              <ScoutField label={t("fieldTopics")} value={brief.topics} onChange={(value) => setBrief({ ...brief, topics: value })} />
              <ScoutField label={t("fieldChannels")} value={brief.channels} onChange={(value) => setBrief({ ...brief, channels: value })} />
              <ScoutField label={t("fieldAudienceFit")} value={brief.audienceFit ?? ""} onChange={(value) => setBrief({ ...brief, audienceFit: value || null })} />
              <ScoutField label={t("fieldDeliverables")} value={brief.deliverables} onChange={(value) => setBrief({ ...brief, deliverables: value })} />
              <ScoutField label={t("fieldCompensation")} value={brief.compensationTypes} onChange={(value) => setBrief({ ...brief, compensationTypes: value })} />
              <ScoutField label={t("fieldMinimumRate")} value={brief.minimumRate == null ? "" : String(brief.minimumRate)} onChange={(value) => setBrief({ ...brief, minimumRate: value ? Number(value) : null })} />
              <ScoutField label={t("fieldCurrency")} value={brief.rateCurrency ?? ""} onChange={(value) => setBrief({ ...brief, rateCurrency: value.toUpperCase() || null })} />
              <ScoutField label={t("fieldExclusions")} value={brief.exclusions} onChange={(value) => setBrief({ ...brief, exclusions: value })} />
              <ScoutField label={t("fieldPreferences")} value={brief.preferences} onChange={(value) => setBrief({ ...brief, preferences: value })} />
            </div>
            <button type="button" className="om-button om-button-primary" disabled={Boolean(busy) || Boolean(run && ["queued", "running", "cancel_requested"].includes(run.status))} onClick={() => void startResearch()}>{busy === "starting" ? t("startingButton") : t("startResearchButton")}</button>
          </section> : null}

          {run ? <section className="om-scout-section">
            <div className="om-scout-section-head"><strong>{t("sectionProspectsTitle")}</strong><small>{run.status.replaceAll("_", " ")}</small></div>
            <div className="om-scout-metrics"><span>{t("metricsQualified", { qualified: run.qualifiedCount, target: run.targetCount })}</span><span>{t("metricsOutreachReady", { count: run.outreachReadyCount })}</span><span>{t("metricsSearches", { count: run.searchesUsed })}</span><span>{t("metricsFetches", { count: run.fetchesUsed })}</span></div>
            {["queued", "running", "cancel_requested"].includes(run.status) ? <button type="button" className="om-button om-button-ghost" disabled={busy === "cancel" || run.status === "cancel_requested"} onClick={() => void cancelRun()}>{run.status === "cancel_requested" ? t("cancellingButton") : t("cancelRunButton")}</button> : null}
            {run.shortfallReason ? <p className="quiet">{run.shortfallReason}</p> : null}
            <CandidateGroup title={t("groupOutreachReadyTitle")} description={t("groupOutreachReadyDescription")} candidates={ready} busy={busy} jurisdiction={jurisdiction} onJurisdiction={setJurisdiction} onRecordJurisdiction={recordJurisdiction} onAction={candidateAction} t={t} dateFormatter={dateFormatter} />
            <CandidateGroup title={t("groupDiscoveriesTitle")} description={t("groupDiscoveriesDescription")} candidates={discoveries} busy={busy} jurisdiction={jurisdiction} onJurisdiction={setJurisdiction} onRecordJurisdiction={recordJurisdiction} onAction={candidateAction} t={t} dateFormatter={dateFormatter} />
          </section> : null}
        </div>
      </aside>
    </>
  );
}

function ScoutField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="om-field"><span className="om-label">{label}</span><input className="om-input" value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function CandidateGroup({ title, description, candidates, busy, jurisdiction, onJurisdiction, onRecordJurisdiction, onAction, t, dateFormatter }: {
  title: string;
  description: string;
  candidates: OutreachCandidate[];
  busy: string | null;
  jurisdiction: Record<string, { code: string; sourceUrl: string }>;
  onJurisdiction: React.Dispatch<React.SetStateAction<Record<string, { code: string; sourceUrl: string }>>>;
  onRecordJurisdiction: (candidate: OutreachCandidate) => Promise<void>;
  onAction: (candidate: OutreachCandidate, action: "shortlist" | "reject" | "research" | "draft") => Promise<void>;
  t: ReturnType<typeof useTranslations>;
  dateFormatter: Intl.DateTimeFormat;
}) {
  return <div className="om-scout-candidate-group">
    <div><strong>{title}</strong><p className="quiet">{description}</p></div>
    {candidates.length ? candidates.map((candidate) => <CandidateCard key={candidate.id} candidate={candidate} busy={busy} jurisdiction={jurisdiction[candidate.id] ?? { code: "", sourceUrl: "" }} onJurisdiction={(next) => onJurisdiction((current) => ({ ...current, [candidate.id]: next }))} onRecordJurisdiction={onRecordJurisdiction} onAction={onAction} t={t} dateFormatter={dateFormatter} />) : <p className="quiet">{t("groupEmpty")}</p>}
  </div>;
}

function CandidateCard({ candidate, busy, jurisdiction, onJurisdiction, onRecordJurisdiction, onAction, t, dateFormatter }: {
  candidate: OutreachCandidate;
  busy: string | null;
  jurisdiction: { code: string; sourceUrl: string };
  onJurisdiction: (next: { code: string; sourceUrl: string }) => void;
  onRecordJurisdiction: (candidate: OutreachCandidate) => Promise<void>;
  onAction: (candidate: OutreachCandidate, action: "shortlist" | "reject" | "research" | "draft") => Promise<void>;
  t: ReturnType<typeof useTranslations>;
  dateFormatter: Intl.DateTimeFormat;
}) {
  const actionBusy = busy?.endsWith(`:${candidate.id}`);
  return <article className="om-scout-candidate-card">
    <div className="om-scout-candidate-title"><div><span className={`om-scout-fit om-scout-fit-${candidate.fit}`}>{candidate.fit}</span><h3>{candidate.displayName}</h3></div><span className="quiet">{candidate.contactReadiness.replaceAll("_", " ")}</span></div>
    <p>{candidate.summary}</p>
    <p className="quiet"><strong>{t("whyLabel")}</strong> {candidate.fitReason}</p>
    {candidate.publicBusinessEmail ? <p><strong>{t("publicBusinessEmailLabel")}</strong> {candidate.publicBusinessEmail}</p> : null}
    {candidate.gaps.length ? <p className="quiet"><strong>{t("gapsLabel")}</strong> {candidate.gaps.join(" · ")}</p> : null}
    {candidate.unknowns.length ? <p className="quiet"><strong>{t("unknownLabel")}</strong> {candidate.unknowns.join(" · ")}</p> : null}
    <details className="om-scout-evidence"><summary>{t("evidenceSummary", { count: candidate.evidence.length })}</summary>{candidate.evidence.map((evidence) => <div key={evidence.id}><a href={evidence.url} target="_blank" rel="noreferrer">{evidence.title} <ExternalLink size={12} /></a><small>{t("evidenceRetrieved", { date: dateFormatter.format(new Date(evidence.retrievedAt)) })}</small><p>{evidence.excerpt}</p></div>)}</details>
    {candidate.status === "shortlisted" ? <div className="om-scout-jurisdiction"><strong>{t("jurisdictionTitle")}</strong><div className="om-scout-grid"><ScoutField label={t("jurisdictionCodeLabel")} value={jurisdiction.code} onChange={(code) => onJurisdiction({ ...jurisdiction, code })} /><ScoutField label={t("jurisdictionSourceUrlLabel")} value={jurisdiction.sourceUrl} onChange={(sourceUrl) => onJurisdiction({ ...jurisdiction, sourceUrl })} /></div><button type="button" className="om-button om-button-secondary" disabled={Boolean(actionBusy)} onClick={() => void onRecordJurisdiction(candidate)}>{t("jurisdictionSaveButton")}</button></div> : null}
    <div className="om-scout-actions">
      {candidate.status === "staged" ? <button type="button" className="om-button om-button-primary" disabled={Boolean(actionBusy)} onClick={() => void onAction(candidate, "shortlist")}>{t("shortlistButton")}</button> : null}
      {candidate.status === "staged" ? <button type="button" className="om-button om-button-secondary" disabled={Boolean(actionBusy)} onClick={() => void onAction(candidate, "research")}>{t("researchMoreButton")}</button> : null}
      {candidate.status === "staged" ? <button type="button" className="om-button om-button-ghost" disabled={Boolean(actionBusy)} onClick={() => void onAction(candidate, "reject")}>{t("rejectButton")}</button> : null}
      {candidate.status === "shortlisted" && candidate.contactReadiness === "outreach_ready" ? <button type="button" className="om-button om-button-primary" disabled={Boolean(actionBusy)} onClick={() => void onAction(candidate, "draft")}>{t("draftButton")}</button> : null}
    </div>
  </article>;
}

function toEditable(brief: Brief): EditableBrief {
  return {
    ...brief,
    collaborationTypes: brief.collaborationTypes.join(", "),
    topics: brief.topics.join(", "),
    channels: brief.channels.join(", "),
    deliverables: brief.deliverables.join(", "),
    compensationTypes: brief.compensationTypes.join(", "),
    exclusions: brief.exclusions.join(", "),
    preferences: brief.preferences.join(", "),
  };
}

function fromEditable(brief: EditableBrief, rawRequest: string) {
  const list = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);
  return {
    title: brief.title,
    rawRequest,
    location: brief.location,
    collaborationTypes: list(brief.collaborationTypes),
    topics: list(brief.topics),
    channels: list(brief.channels),
    audienceFit: brief.audienceFit,
    deliverables: list(brief.deliverables),
    compensationTypes: list(brief.compensationTypes),
    minimumRate: brief.minimumRate,
    rateCurrency: brief.rateCurrency,
    startsAt: brief.startsAt,
    endsAt: brief.endsAt,
    exclusions: list(brief.exclusions),
    preferences: list(brief.preferences),
  };
}

async function refreshWorkspace(app: AppTransport, update: (updater: (workspace: Workspace) => Workspace) => void, t: ReturnType<typeof useTranslations>) {
  const response = await app.workspace.read();
  const payload = await response.json().catch(() => ({})) as { workspace?: Workspace; error?: string };
  if (!response.ok || !payload.workspace) throw new Error(payload.error ?? t("shortlistRefreshError"));
  update(() => payload.workspace!);
}
