"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { localizedCopy } from "@/lib/preferences";
import { UpdateScheduleDeletionReview } from "@/components/manager-workspace/UpdateScheduleDeletionReview";
import { TodayCalendarColorGroup } from "@/components/today/TodayCalendarColorGroup";
import type { ChatMessage } from "@/lib/types";
import { ManagerWorkspaceProvider } from "@/components/manager-workspace/ManagerWorkspaceProvider";
import { AppShell } from "@/components/chrome/AppShell";
import { ProjectsSurface } from "@/components/manager-workspace/ProjectsSurface";
import { CalendarRouteSurface } from "@/components/manager-workspace/CalendarRouteSurface";
import { UpdatesHistoryView } from "@/components/manager-workspace/UpdatesHistoryView";
import { ChatRouteSurface } from "@/components/manager-workspace/ChatRouteSurface";
import { RelationshipsRouteSurface, KnowledgeRouteSurface } from "@/components/manager-workspace/route-surfaces";
import { GlobalTodaySurface } from "@/components/today/GlobalTodaySurface";
import { useTodayProjectionActivation } from "@/components/today/today-projection-context";
import { TodayProjectionProvider } from "@/components/today/today-projection-provider";
import { DownloadProvider } from "@/components/downloads/DownloadProvider";
import { navigateClient, subscribeClientNavigation } from "@/lib/client-navigation";
import { GUIDE_CHANNEL, validGuideStep } from "./protocol";
import { GUIDE_USER, GUIDE_PROJECT, type createGuideTransport } from "./sample-transport";

type Step = { path: string; nav?: string; tab?: string; compareEmail?: boolean; selector: string };
export const tourSteps: Step[] = [
  { path: "/today", nav: "today", selector: '[data-guide-nav="today"]' },
  ...["updates", "schedule", "action", "work"].map(card => ({ path: "/today", compareEmail: card === "work", selector: `[data-guide-card="${card==="action"?"updates":card}"]` })),
  { path: "/manager", nav: "manager", selector: ".manager-conversation-main" },
  { path: "/projects", nav: "projects", selector: '[data-guide-panel="projects"]' },
  { path: `/projects?project=${GUIDE_PROJECT}`, selector: '[data-guide-panel="overview"]' },
  { path: `/projects?project=${GUIDE_PROJECT}`, tab: "objectives", selector: '[data-guide-panel="objectives"]' },
  { path: `/projects?project=${GUIDE_PROJECT}`, tab: "timeline", selector: '[data-guide-panel="timeline"]' },
  { path: "/calendar", nav: "calendar", selector: '[data-guide-panel="calendar"]' },
  { path: "/relationships", nav: "relationships", selector: "#om-main-content .om-main-scroll" },
  { path: "/knowledge?view=notes", nav: "knowledge", tab: "notes", selector: ".om-notes-workspace" },
  { path: "/knowledge?view=memory", tab: "memory", selector: ".om-memory-body" },
  { path: "/manager?tab=tasks&kind=recurring", selector: ".recurring-tasks-panel" },
  { path: "/knowledge?view=files&file=11111111-1111-4111-8111-111111111111", selector: '[data-guide-tab="files"]' }
];
const find = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).find(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
const tab = (value: string) => find(`[data-guide-tab="${value}"]`);

type Sample = ReturnType<typeof createGuideTransport>;
export function GuideWorkspace({ sample, assistantName, session, initialStep }: {
  sample: Sample; assistantName: string; session: string; initialStep: number;
}) {
  return <DownloadProvider userId={GUIDE_USER}><ManagerWorkspaceProvider initialWorkspace={sample.workspace} userId={GUIDE_USER} authEmail="you@example.invalid" signOut={async () => {}} transport={sample.transport}>
    <TodayProjectionProvider><AppShell><GuideRoute /></AppShell></TodayProjectionProvider><GuideCoach sample={sample} assistantName={assistantName} session={session} initialStep={initialStep} />
  </ManagerWorkspaceProvider></DownloadProvider>;
}
function GuideRoute() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => subscribeClientNavigation(() => setPath(location.pathname)), []);
  // As before, the guide only runs Today while its Today page is showing.
  useTodayProjectionActivation(path === "/today" ? true : null);
  if (path === "/today") return <GlobalTodaySurface />;
  if (path === "/updates") return <UpdatesHistoryView />;
  if (path === "/projects") return <ProjectsSurface active />;
  if (path === "/calendar") return <CalendarRouteSurface />;
  if (path === "/manager") return <ChatRouteSurface />;
  if (path === "/relationships") return <RelationshipsRouteSurface />;
  if (path === "/knowledge") return <KnowledgeRouteSurface showManagerNoteRecovery={false} />;
  return null;
}
function GuideCoach({ sample, session, initialStep }: { sample: Sample; assistantName: string; session: string; initialStep: number }) {
  const t = useTranslations("interactiveGuide"), locale = useLocale();
  const l = (en:string, zh:string, ja:string) => localizedCopy(locale,en,zh,ja);
  const [step, setStep] = useState(validGuideStep(initialStep) ? initialStep : 0);
  const [locationKey, setLocationKey] = useState(location.pathname + location.search);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [missing, setMissing] = useState(false);
  const selectedConversation = useRef(false);
  const coach = useRef<HTMLElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const [coachHeight, setCoachHeight] = useState(280);
  const [viewport, setViewport] = useState({ width: innerWidth, height: innerHeight });
  const stage = tourSteps[step];
  const pendingNav = Boolean(stage.nav && (step === 0 || locationKey.split("?")[0] !== stage.path.split("?")[0]));
  const pendingTab = stage.tab === "memory" && !locationKey.includes("view=memory");
  const send = useCallback((kind: "ready" | "step" | "finish", extra = {}) => { parent.postMessage({ channel: GUIDE_CHANNEL, session, kind, ...extra }, location.origin); }, [session]);
  useEffect(() => { send("ready"); }, [send]);
  useEffect(() => subscribeClientNavigation(() => {
    setLocationKey(location.pathname + location.search);
    if (step === 0 && location.pathname === "/today") setStep(1);
  }), [step]);
  useEffect(() => { send("step", { step }); heading.current?.focus({ preventScroll: true }); }, [step, send]);
  useLayoutEffect(() => {
    if (!coach.current) return;
    const measure = () => { if (coach.current) setCoachHeight(Math.min(innerHeight - 24, coach.current.scrollHeight + 2)); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(coach.current); return () => observer.disconnect();
  }, [step, locationKey]);
  useEffect(() => {
    const resize = () => setViewport({ width: innerWidth, height: innerHeight });
    window.addEventListener("resize", resize); return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    let target: HTMLElement | undefined;
    const missingTimer = setTimeout(() => setMissing(true), 4500);
    const update = () => {
      if (stage.tab && stage.tab !== "memory" && location.pathname === "/projects") {
        const control = tab(stage.tab); if (control?.getAttribute("aria-selected") !== "true") control?.click();
      }
      if (step === 5 && location.pathname === "/manager") {
        const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === sample.conversationTitle);
        if (button && !selectedConversation.current) { selectedConversation.current = true; button.click(); }
      }
      const selector = pendingNav ? `[data-guide-nav="${stage.nav}"]` : pendingTab ? '[data-guide-tab="memory"]' : stage.selector;
      let next = step === 3 && location.pathname === "/updates" ? find(".om-updates-history") : find(selector);
      if (pendingNav && !next && innerWidth < 900) { find("[data-guide-menu]")?.click(); next = find(selector); }
      if (next !== target) {
        target?.classList.remove("product-guide-target"); target = next; target?.classList.add("product-guide-target");
        target?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      if (target) { clearTimeout(missingTimer); setMissing(false); }
      const bounds = target?.getBoundingClientRect();
      setRect(old => bounds && old && Math.abs(old.x-bounds.x)<1 && Math.abs(old.y-bounds.y)<1 && old.width===bounds.width && old.height===bounds.height ? old : bounds ?? null);
    };
    const timer = setInterval(update, 200); update();
    window.addEventListener("resize", update); window.addEventListener("scroll", update, true);
    return () => { clearInterval(timer); clearTimeout(missingTimer); target?.classList.remove("product-guide-target"); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [step, stage, pendingNav, pendingTab, sample]);
  function move(index: number) {
    if (index >= tourSteps.length) { send("finish", { status: "completed" }); return; }
    setMissing(false); setRect(null); setStep(index);
    const next = tourSteps[index];
    if (!next.nav && next.tab !== "memory") navigateClient(next.path, { replace: true });
    if (index === 12) navigateClient(next.path, { replace: true });
  }
  function forward() {
    if (pendingNav) { const control = find(`[data-guide-nav="${stage.nav}"]`); if (control) control.click(); else navigateClient(stage.path, { replace: true }); return; }
    if (pendingTab) { tab("memory")?.click(); return; }
    move(step + 1);
  }
  const width = Math.min(340, viewport.width - 24), margin = 12;
  let left = viewport.width-width-margin, top = Math.max(margin, viewport.height-coachHeight-margin);
  const phone = viewport.width <= 600;
  const dockCoach = phone || stage.selector === ".recurring-tasks-panel";
  const dockedHeight = phone ? Math.min(coachHeight, Math.floor(viewport.height * 0.46)) : coachHeight;
  if (dockCoach) top = Math.max(margin, viewport.height - dockedHeight - margin);
  useEffect(() => {
    if (!dockCoach) return;
    const shell = document.querySelector<HTMLElement>(".om-app-shell");
    if (!shell) return;
    shell.dataset.guideDocked = "true";
    shell.style.setProperty("--guide-workspace-height", Math.max(120, viewport.height - dockedHeight - 2 * margin) + "px");
    return () => {
      delete shell.dataset.guideDocked;
      shell.style.removeProperty("--guide-workspace-height");
    };
  }, [dockCoach, viewport.height, dockedHeight]);
  if (rect && !dockCoach) {
    const candidates = [
      { left: rect.right+16, top: Math.max(margin, rect.top) }, { left: rect.left-width-16, top: Math.max(margin, rect.top) },
      { left: Math.max(margin, Math.min(viewport.width-width-margin, rect.left)), top: rect.bottom+14 },
      { left: Math.max(margin, Math.min(viewport.width-width-margin, rect.left)), top: rect.top-coachHeight-14 }
    ];
    const fit = candidates.find(point => point.left>=margin && point.left+width<=viewport.width-margin && point.top>=margin && point.top+coachHeight<=viewport.height-margin);
    if (fit) ({ left, top } = fit);
  }
  return <>
    {rect && <div className="product-guide-spotlight" aria-hidden style={{ left: rect.x-4, top: rect.y-4, width: rect.width+8, height: rect.height+8 }} />}
    <aside ref={coach} className="product-guide-coach" aria-label={t("title")} style={{ left, top, width, maxHeight: Math.max(0, viewport.height-top-margin) }}>
      <div className="product-guide-coach-head"><small>{t("count", { current: step+1, total: tourSteps.length })}</small><button type="button" aria-label={t("close")} onClick={() => send("finish", { status: "skipped" })}>×</button></div>
      <h2 ref={heading} tabIndex={-1}>{t(`steps.${step}.title`)}</h2><p>{t(`steps.${step}.text`)}</p>
      {step === 3 && <details className="product-guide-email-comparison">
        <summary>{l("Try calendar conflict review","试用日历冲突审核","予定の確認を試す")}</summary>
        <p>{l("Check the evidence, select a date, then choose Review removals and confirm. This example only changes the sample calendar.","查看依据并选择日期，然后点击审核移除项并确认。此操作仅更改示例日历。","根拠と日付を確認し、「削除内容を確認」を選んでから確定します。変更されるのはサンプルのカレンダーだけです。")}</p>
        <p>{t("dismissedConflictExample")}</p>
        <UpdateScheduleDeletionReview id="guide-schedule-finding" disabled={false} />
        <TodayCalendarColorGroup messages={(["guide-color-1","guide-color-2"].map(id=>({id,role:"assistant",body:"",updateFinding:{id,summary:"",significance:"",nextStep:"",urgent:false,sources:[]}})) as ChatMessage[])} />
      </details>}
      {stage.compareEmail && <details className="product-guide-email-comparison">
        <summary>{t("emailComparison.title")}</summary>
        <p>{t("emailComparison.example")}</p>
        <blockquote>{t("emailComparison.email")}</blockquote>
        <dl>
          <dt>{t("emailComparison.manual")}</dt>
          <dd>{t("emailComparison.manualText")}</dd>
          <dt>{t("emailComparison.ai")}</dt>
          <dd>{t("emailComparison.aiText")}</dd>
        </dl>
        <p>{t("emailComparison.optional")}</p>
      </details>}
      {missing && <p role="status">{t("missing")}</p>}
      <footer><button type="button" disabled={step===0} onClick={() => move(step-1)}>{t("back")}</button>
        <button type="button" className="product-guide-next" onClick={forward}>{t(pendingNav || pendingTab ? "open" : step===tourSteps.length-1 ? "finish" : "next")}</button>
        <button type="button" onClick={() => send("finish", { status: "skipped" })}>{t("skip")}</button></footer>
    </aside>
  </>;
}
