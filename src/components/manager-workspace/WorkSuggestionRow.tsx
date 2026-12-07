"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Mail, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { WorkSuggestionCard } from "./WorkSuggestions";

export function suggestionHelpKind(s: WorkSuggestionCard) {
  return s.assessment.helpKind ?? (s.assessment.basis === "optional_opportunity" ? "decide" : "prepare");
}

function SuggestionContext({ suggestion: s }: { suggestion: WorkSuggestionCard }) {
  const t = useTranslations("workSuggestions");
  const locale = useLocale();
  const deadline = s.deadlineAt && Number.isFinite(Date.parse(s.deadlineAt))
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", ...(/^\d{4}-\d{2}-\d{2}$/.test(s.deadlineAt) ? { timeZone: "UTC" } : { timeStyle: "short" }) }).format(new Date(s.deadlineAt)) : undefined;
  return <>
    <p>{s.assessment.explanation || s.summary}</p>
    {!s.assessment.explanation && <p>{t("helpDescription." + suggestionHelpKind(s))}</p>}
    <p className="quiet">{s.source.sender} · {s.source.subject}</p>
    {deadline && <p className="quiet">{s.assessment.deadlineLabel || (s.destination === "consider" ? t("opportunityCloses") : t("due"))}: {deadline}</p>}
  </>;
}

export function WorkSuggestionRow({ suggestion: s, busy, onOpen, onDismiss }: {
  suggestion: WorkSuggestionCard; busy: boolean; onOpen: () => void; onDismiss: () => void;
}) {
  const t = useTranslations("workSuggestions");
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [position, setPosition] = useState<{ left: number; top: number; width: number }>();
  const clear = () => { clearTimeout(timer.current); };
  const hide = () => { clear(); setPosition(undefined); };
  const schedule = () => {
    clear();
    timer.current = setTimeout(() => {
      const rect = row.current?.getBoundingClientRect();
      if (rect) setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - 532)), top: rect.bottom + 4, width: Math.min(520, window.innerWidth - 24) });
    }, 350);
  };
  const leave = () => { clear(); timer.current = setTimeout(() => setPosition(undefined), 180); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!position || !preview.current) return;
    const rect = preview.current.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 12) setPosition({ ...position, top: Math.max(12, window.innerHeight - rect.height - 12) });
  }, [position]);
  useEffect(() => {
    if (!position) return;
    const dismiss = () => { clearTimeout(timer.current); setPosition(undefined); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    window.addEventListener("keydown", key);
    window.addEventListener("resize", dismiss);
    const scroll = (event: Event) => { if (!(event.target instanceof Node) || !preview.current?.contains(event.target)) dismiss(); };
    window.addEventListener("scroll", scroll, true);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("resize", dismiss); window.removeEventListener("scroll", scroll, true); };
  }, [position]);
  return <div className="om-work-suggestion-row" ref={row} onKeyDown={event => { if (event.key === "Escape") hide(); }} onPointerEnter={event => { if (event.pointerType !== "touch") schedule(); }} onPointerLeave={leave}>
    <button className="om-work-suggestion-prompt" aria-describedby={position ? id : undefined} onFocus={schedule} onBlur={hide} onClick={() => { hide(); onOpen(); }}>
      <Mail size={18} aria-hidden="true" /><span>{s.title}</span>
    </button>
    <button className="om-icon-button" disabled={busy} aria-label={t("dismissSuggestion", { title: s.title })} onClick={onDismiss}><X size={16} aria-hidden="true" /></button>
    {position && createPortal(<div ref={preview} id={id} role="tooltip" className="om-work-suggestion-preview" style={position} onPointerEnter={clear} onPointerLeave={leave}><SuggestionContext suggestion={s} /></div>, document.body)}
  </div>;
}

export function WorkSuggestionHelpPanel({ suggestion, children, actions, onClose }: {
  suggestion: WorkSuggestionCard; children: ReactNode; actions: ReactNode; onClose: () => void;
}) {
  const t = useTranslations("workSuggestions");
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    close.current?.focus();
    const key = (event: KeyboardEvent) => {
      // A source-email sheet may temporarily be above this panel.
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      if (dialogs.at(-1) !== panel.current) return;
      if (event.key === "Escape") { event.preventDefault(); closeHandler.current(); }
      if (event.key !== "Tab") return;
      const focusable = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input, select, summary, [tabindex="0"]') ?? [])].filter(el => el.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="om-work-help-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} role="dialog" aria-modal="true" aria-labelledby={id} className="om-work-help-panel">
      <header><h3 id={id}>{suggestion.title}</h3><button ref={close} className="om-icon-button" aria-label={t("closeHelp")} onClick={onClose}><X size={18} aria-hidden="true" /></button></header>
      <div className="om-work-help-body"><SuggestionContext suggestion={suggestion} />{children}</div>
      <footer>{actions}</footer>
    </section>
  </div>;
}
