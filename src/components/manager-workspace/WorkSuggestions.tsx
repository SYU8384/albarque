"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { startBackoffPolling } from "@/lib/visible-polling";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Mail, X } from "lucide-react";
import { WorkSuggestionRow, WorkSuggestionHelpPanel, suggestionHelpKind } from "./WorkSuggestionRow";
import { SUGGESTION_EMAIL_TYPES, normalizeSuggestionSender, suggestionLabels, type SuggestionAssessment, type SuggestionCategory, type SuggestionDestination, type SuggestionMode, type SuggestionPreferences } from "@/lib/work-suggestion-policy";
import type { ReviewPacketSummary } from "./route-surfaces";
type RuleCommand = { scope: "global" | "category" | "sender" | "email_type"; value?: string; mode: SuggestionMode | null };
export type WorkSuggestionCard = {
  proposalId: string; mutationId: string; title: string; summary: string; deadlineAt?: string;
  source: { id: string; sender: string; subject: string; receivedAt: string };
  assessedAt: string;
  evidenceSources?: Array<{ id: string; sender: string; subject: string; receivedAt: string }>;
  contextLimited?: boolean;
  packet: ReviewPacketSummary; destination: SuggestionDestination; categories: SuggestionCategory[]; assessment: SuggestionAssessment;
};
type Visibility = { categories: Record<string, boolean>; showUncategorized: boolean };
type Page = { hasUncategorized?: boolean; analysisIssue?: "runtime_credentials" | null; suggestions: WorkSuggestionCard[]; counts: { for_you: number; consider: number }; page: number; hasMore: boolean; categories: SuggestionCategory[]; pendingAnalysis: number; suppressed: Record<string, number>; rejected: Array<{ id: string; title: string; decidedAt: string }> };
const emptyPage: Page = { suggestions: [], counts: { for_you: 0, consider: 0 }, page: 1, hasMore: false, categories: [], pendingAnalysis: 0, suppressed: {}, rejected: [] };

export function WorkSuggestions({ onPreview, onTaskAdded, onRejectedChange, onHelp, onCountChange }: {
  onPreview: (suggestion: WorkSuggestionCard, emailId?: string) => void;
  onTaskAdded: () => Promise<void>;
  onHelp?: (suggestion: WorkSuggestionCard) => void;
  onCountChange?: (count: number) => void;
  onRejectedChange: (items: Page["rejected"]) => void;
}) {
  const { workApi } = useProductTransport();
  const locale = useLocale();
  const t = useTranslations("workSuggestions");
  const labels = suggestionLabels[locale.startsWith("zh") ? "zh" : locale.startsWith("ja") ? "ja" : "en"];
  const [selected, setSelected] = useState<WorkSuggestionCard>();
  const resolveInFlight = useRef(false);
  const [category, setCategory] = useState("default");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page>(emptyPage);
  useEffect(() => {
    onCountChange?.(data.counts.for_you + data.counts.consider);
  }, [data.counts.for_you, data.counts.consider, onCountChange]);
  const [settings, setSettings] = useState<{ preferences: SuggestionPreferences; categories: SuggestionCategory[]; visibility: Visibility }>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [undo, setUndo] = useState<RuleCommand>();
  const [confirmType, setConfirmType] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const requestRef = useRef<AbortController | null>(null);
  const [dataKey, setDataKey] = useState("");
  const filterKey = category + ":" + page;
  const hasCurrentData = dataKey === filterKey;
  const [settingsError, setSettingsError] = useState("");
  const confirmationRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (confirmType) confirmationRef.current?.focus(); }, [confirmType]);
  const rejectedCallback = useRef(onRejectedChange);
  rejectedCallback.current = onRejectedChange;

  const load = useCallback(async () => {
    const current = ++sequence.current;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    try {
      const result = await workApi.listTaskSuggestions<Page>({ destination: "all", category, page }, controller.signal, t("errorRequestUpdate"));
      if (current !== sequence.current || controller.signal.aborted) return;
      if (!result.counts || !Array.isArray(result.suggestions) || result.suggestions.some((s: WorkSuggestionCard) => !s.assessment)) throw new Error(t("errorAnalysisNotReady"));
      setSelected(previous => previous ? result.suggestions.find(s => s.proposalId === previous.proposalId && s.mutationId === previous.mutationId && s.assessedAt === previous.assessedAt) : undefined);
      setData({ ...emptyPage, ...result }); setDataKey(filterKey); rejectedCallback.current(result.rejected ?? []); setError("");
    } catch (e) { if (current === sequence.current && !controller.signal.aborted) setError(e instanceof Error ? e.message : t("errorLoad")); }
    finally { if (current === sequence.current && !controller.signal.aborted) setLoading(false); }
  }, [category, page, filterKey, t, workApi]);
  useEffect(() => { void load(); return () => { requestRef.current?.abort(); }; }, [load]);
  useEffect(() => { const focus = () => void load(); window.addEventListener("focus", focus); return () => window.removeEventListener("focus", focus); }, [load]);
  useEffect(() => {
    if (!data.pendingAnalysis || data.analysisIssue || error) return;
    return startBackoffPolling(30_000, () => {
      if (document.visibilityState === "visible") void load();
    });
  }, [data.pendingAnalysis, data.analysisIssue, error, load]);
  const loadSettings = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await workApi.getSuggestionSettings<{ preferences: SuggestionPreferences; categories: SuggestionCategory[]; visibility: Visibility }>(signal, t("errorLoad"));
      if (!Array.isArray(result.categories) || !result.visibility) throw new Error(t("errorLoad"));
      if (!signal?.aborted) { setSettings(result); setSettingsError(""); }
    } catch (e) { if (!signal?.aborted) setSettingsError(e instanceof Error ? e.message : t("errorLoad")); }
  }, [t, workApi]);
  useEffect(() => { const controller = new AbortController(); void loadSettings(controller.signal); return () => controller.abort(); }, [loadSettings]);
  async function openSettings() { setSettingsOpen(true); await loadSettings(); }
  async function saveVisibility(categoryId: string, visible: boolean) {
    setBusy(true);
    try {
      await workApi.updateSuggestionSettings({ scope: "visibility", categoryId, visible }, t("errorRequestUpdate"));
      await loadSettings();
      await load();
    } catch (e) { setSettingsError(e instanceof Error ? e.message : t("errorSavePreference")); }
    finally { setBusy(false); }
  }
  async function save(command: RuleCommand, isUndo = false) {
    setBusy(true);
    try {
      const result = await workApi.updateSuggestionSettings<{ undo?: RuleCommand }>(command, t("errorRequestUpdate"));
      setUndo(isUndo ? undefined : result.undo); setConfirmType(undefined);
      await loadSettings();
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : t("errorSavePreference")); }
    finally { setBusy(false); }
  }
  async function resolve(s: WorkSuggestionCard, action: "accept" | "reject") {
    if (resolveInFlight.current) return;
    resolveInFlight.current = true;
    setBusy(true);
    try {
      await workApi.resolveTaskSuggestion({ proposalId: s.proposalId, mutationId: s.mutationId, action, expectedUpdatedAt: s.packet.updatedAt, expectedAssessmentAt: s.assessedAt }, t("errorRequestUpdate"));
      setSelected(undefined);
      if (action === "accept") await onTaskAdded();
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : t("errorUpdateSuggestion")); }
    finally { resolveInFlight.current = false; setBusy(false); }
  }
  const modeOptions = <><option value="balanced">{t("modeBalanced")}</option><option value="personal_only">{t("modePersonalOnly")}</option><option value="off">{t("modeOff")}</option></>;
  const categories = settings?.categories ?? data.categories;
  return <section className="om-commitment-suggestions" aria-label={t("ariaLabel")}>
    <header className="om-commitment-section-header"><div><p className="om-commitment-kicker">{t("kicker")}</p><h2>{t("title")}</h2></div>
      <button className="om-button om-button-secondary" onClick={() => void openSettings()}>{t("settingsButton")}</button></header>
    <nav className="om-work-suggestion-filters" aria-label={t("filterAriaLabel")}>
      {[{ id: "default", name: t("filterDefault") }, { id: "all", name: t("filterAll") }, ...categories, ...(data.hasUncategorized ? [{ id: "uncategorized", name: t("filterUncategorized") }] : [])].map(c => <button key={c.id} className="om-button om-button-secondary om-work-category-filter" aria-pressed={category === c.id} onClick={() => { setCategory(c.id); setPage(1); setSelected(undefined); }}>{c.name}</button>)}
    </nav>
    {settingsError && <p role="alert" className="om-form-error">{settingsError} <button className="om-text-button" onClick={() => void loadSettings()}>{t("refresh")}</button></p>}
    {error && <p role="alert" className="om-form-error">{error} <button className="om-text-button" onClick={() => void load()}>{t("refresh")}</button></p>}
    {undo && <p role="status">{t("preferenceSaved")} <button disabled={busy} onClick={() => void save(undo, true)}>{t("undo")}</button></p>}
    {confirmType && <div className="om-work-suggestion-settings" role="group" ref={confirmationRef} tabIndex={-1} aria-label={t("confirmSuppressAriaLabel")}>
      <p>{t.rich("confirmSuppressPrompt", { type: labels[confirmType as keyof typeof labels], strong: (chunks) => <strong>{chunks}</strong> })}</p>
      <button disabled={busy} onClick={() => void save({ scope: "email_type", value: confirmType, mode: "off" })}>{t("suppressEmailType")}</button> <button onClick={() => setConfirmType(undefined)}>{t("cancel")}</button>
    </div>}
    {settingsOpen && <div className="om-work-suggestion-settings" role="region" aria-label={t("settingsAriaLabel")}>
      <h3>{t("settingsTitle")}</h3><p>{t("settingsDescription")}</p>
      {!settings ? <p>{t("loadingSettings")}</p> : <>
        <fieldset className="om-work-visibility"><legend>{t("defaultViewTitle")}</legend><p>{t("defaultViewDescription")}</p>
          {[...settings.categories, { id: "uncategorized", name: t("filterUncategorized") }].map(c => <label key={c.id}><input type="checkbox" disabled={busy} checked={c.id === "uncategorized" ? settings.visibility.showUncategorized : settings.visibility.categories[c.id] !== false} onChange={e => void saveVisibility(c.id, e.target.checked)} />{c.name}<span className="quiet">{t("showInDefault")}</span></label>)}
        </fieldset>
        <label>{t("defaultModeLabel")} <select disabled={busy} value={settings.preferences.globalMode} onChange={e => void save({ scope: "global", mode: e.target.value as SuggestionMode })}>{modeOptions}</select></label>
        {settings.categories.map(c => <label key={c.id}>{c.name}<select aria-label={c.name + " " + t("modeAria")} disabled={busy} value={settings.preferences.rules.find(r => r.scope === "category" && r.value === c.id)?.mode ?? "inherit"} onChange={e => void save({ scope: "category", value: c.id, mode: e.target.value === "inherit" ? null : e.target.value as SuggestionMode })}><option value="inherit">{t("inherit")}</option>{modeOptions}</select></label>)}
        <h4>{t("suppressedRulesTitle")}</h4>
        {settings.preferences.rules.filter(r => r.scope !== "category").map(r => <p key={r.scope + r.value}>{r.scope === "email_type" ? labels[r.value as keyof typeof labels] : r.value} <button disabled={busy} onClick={() => void save({ ...r, mode: null })}>{t("removeSuppression")}</button></p>)}
        <label>{t("suppressEmailTypeLabel")}<select value="" disabled={busy} onChange={e => setConfirmType(e.target.value)}><option value="">{t("chooseType")}</option>{SUGGESTION_EMAIL_TYPES.map(type => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
        <form onSubmit={e => { e.preventDefault(); const form = e.currentTarget; const value = String(new FormData(form).get("sender") ?? ""); void save({ scope: "sender", value, mode: "off" }); }}><label>{t("senderAddressLabel")}<input name="sender" type="email" required placeholder={t("senderAddressPlaceholder")} /></label><button disabled={busy}>{t("suppressSender")}</button></form>
      </>}
      <button onClick={() => setSettingsOpen(false)}>{t("closeSettings")}</button>
    </div>}
    <div id="work-suggestion-panel" role="region" aria-label={t("title")} aria-busy={loading}>
      {!hasCurrentData && loading ? <div className="om-work-skeleton" role="status" aria-label={t("loading")}><span /><span /><span /></div> : hasCurrentData && data.suggestions.length === 0 ? <p className="quiet">{data.analysisIssue ? t("pausedAnalysis") : data.pendingAnalysis ? t("pendingAnalysis") : t("emptySection")}</p> : null}
      {hasCurrentData && loading && <p className="quiet" role="status">{t("refreshing")}</p>}
      {hasCurrentData && data.analysisIssue && <p role="alert">{t("runtimeAuthError")}</p>}
      {hasCurrentData && !!data.pendingAnalysis && <p className="quiet">{t("awaitingAnalysis", { count: data.pendingAnalysis })} {!data.analysisIssue && t("awaitingAnalysisAutoUpdate")} <button onClick={() => void load()}>{t("refresh")}</button></p>}
      <div className="om-commitment-suggestion-rail">
        {hasCurrentData && data.suggestions.map(s => <WorkSuggestionRow key={s.proposalId + s.mutationId} suggestion={s} busy={busy} onOpen={() => setSelected(s)} onDismiss={() => void resolve(s, "reject")} />)}
      </div>
      <div className="om-work-suggestion-tabs"><button className="om-button om-button-secondary" disabled={loading || !hasCurrentData || data.page <= 1} onClick={() => setPage(data.page - 1)}>{t("previous")}</button><span>{hasCurrentData ? t("page", { page: data.page }) : "—"}</span><button className="om-button om-button-secondary" disabled={loading || !hasCurrentData || !data.hasMore} onClick={() => setPage(data.page + 1)}>{t("next")}</button></div>
    </div>
    {selected && <WorkSuggestionHelpPanel suggestion={selected} onClose={() => setSelected(undefined)} actions={<>
      <button className="om-button om-button-primary" disabled={busy || !onHelp} onClick={() => { onHelp?.(selected); setSelected(undefined); }}>{t("helpAction." + suggestionHelpKind(selected))}</button>
      <button className="om-button om-button-secondary" disabled={busy} aria-label={t("addToTodo", { title: selected.title })} onClick={() => void resolve(selected, "accept")}><Check size={16} aria-hidden="true" />{t("acceptShort")}</button>
      <button className="om-button om-button-secondary" disabled={busy} onClick={() => void resolve(selected, "reject")}><X size={16} aria-hidden="true" />{t("dismissShort")}</button>
    </>}>
      {error && <p role="alert" className="om-form-error">{error}</p>}
      <button className="om-text-button" onClick={() => onPreview(selected)}><Mail size={16} aria-hidden="true" />{t("viewSource")}</button>
      <div className="om-work-card-meta">{selected.categories.map(c => <span className="om-chip" key={c.id}>{c.name}</span>)}</div>
      <section aria-label={t("whySuggestion")} className="om-work-evidence">
        <h4>{t("whySuggestion")}</h4>
        <p>{t("interpretation")}</p>
        <p><strong>{t("suggestedAction")}</strong> {selected.assessment.action}</p>
        <p><strong>{t("reasonLabel")}</strong> {selected.assessment.relevance}</p>
        <p className="quiet">{selected.destination === "consider" ? t("optionalAction") : labels[selected.assessment.basis]}</p>
        <h4>{t("sourceEvidence")}</h4>
        {[...selected.assessment.ownershipEvidence, ...selected.assessment.relevanceEvidence, ...(selected.assessment.deadlineEvidence ?? [])].filter((e, idx, arr) => arr.findIndex(x => x.messageId === e.messageId && x.quote === e.quote) === idx).map((e, idx) => {
          const source = selected.evidenceSources?.find(s => s.id === e.messageId) ?? (e.messageId === selected.source.id ? selected.source : undefined);
          return <blockquote key={idx}><p>{e.quote}</p>{source && <p className="quiet">{source.sender} · {source.subject}{Number.isFinite(Date.parse(source.receivedAt)) && <> · {new Intl.DateTimeFormat(locale, {dateStyle:"medium", timeStyle:"short"}).format(new Date(source.receivedAt))}</>}</p>}<button className="om-text-button" onClick={() => onPreview(selected, e.messageId)}>{t("viewSource")}</button></blockquote>;
        })}
        {!selected.deadlineAt && <p className="quiet">{t("noEvidencedDeadline")}</p>}
        <h4>{t("missingInformation")}</h4>
        {selected.assessment.missingInformation?.length ? <ul>{selected.assessment.missingInformation.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="quiet">{t("confirmBeforeAction")}</p>}
        <p className="quiet">{selected.contextLimited ? t("limitedContext") : t("contextScope")}</p>
      </section>
      <details><summary>{t("suggestionOptions")}</summary><div className="om-work-suggestion-menu">
        <button disabled={busy} onClick={() => { void save({ scope: "sender", value: normalizeSuggestionSender(selected.source.sender), mode: "off" }); setSelected(undefined); }}>{t("suppressThisSender")}</button>
        <button disabled={busy} onClick={() => { setConfirmType(selected.assessment.emailType); setSelected(undefined); }}>{t("suppressThisEmailType")}</button>
        <button onClick={() => { void openSettings(); setSelected(undefined); }}>{selected.categories.length ? t("changeCategory") : t("changeUncategorized")}</button>
      </div></details>
    </WorkSuggestionHelpPanel>}
    {!!Object.keys(data.suppressed).length && <details><summary>{t("hiddenByRules")}</summary><div>{Object.entries(data.suppressed).map(([reason, count]) => <p key={reason}>{reason}: {count}</p>)}</div></details>}
  </section>;
}
