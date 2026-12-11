"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown, ChevronRight, UserPlus, X } from "lucide-react";
import { useProductTransport } from "@/lib/product-transport/context";
import type { PersonSuggestion } from "@/lib/relationship-people-suggestions";
import type { WorkspaceContact } from "@/lib/types";
import { relationshipInitials } from "./RelationshipAvatar";

const COLLAPSED_KEY = "albarque.relationships.suggestionsCollapsed";
const FIRST_ROWS = 8;

function readCollapsed() {
  try { return window.localStorage.getItem(COLLAPSED_KEY) === "1"; } catch { return false; }
}

function shortDate(value: string, locale: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" }).format(date);
}

/**
 * People the owner writes to, offered for the owner to add as Relationships. Nothing is saved
 * until the owner ticks people and presses Add; "Not a relationship" stops a suggestion for good.
 */
export function RelationshipPeopleSuggestions({ onAdded }: { onAdded: (relationships: WorkspaceContact[] | undefined) => void }) {
  const { relationships } = useProductTransport();
  const t = useTranslations("route.relationships.suggestions");
  const locale = useLocale();
  const [suggestions, setSuggestions] = useState<PersonSuggestion[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setCollapsed(readCollapsed());
    const controller = new AbortController();
    relationships.suggestions.list(controller.signal)
      .then(result => setSuggestions(result.suggestions ?? []))
      .catch(() => {
        // Suggestions are optional; the directory stays usable without them.
      });
    return () => controller.abort();
  }, [relationships]);

  if (!suggestions.length) return null;

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0"); } catch { /* per-device preference only */ }
  };
  const visible = showAll ? suggestions : suggestions.slice(0, FIRST_ROWS);
  const allPicked = suggestions.every(person => picked.has(person.email));
  const toggle = (email: string) => setPicked(current => {
    const next = new Set(current);
    if (next.has(email)) next.delete(email); else next.add(email);
    return next;
  });

  async function decide(body: { add?: Array<{ email: string; name: string }>; dismiss?: string[] }) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await relationships.suggestions.decide(body);
      const done = new Set([...(body.add ?? []).map(person => person.email), ...(body.dismiss ?? [])]);
      setSuggestions(current => current.filter(person => !done.has(person.email)));
      setPicked(current => new Set([...current].filter(email => !done.has(email))));
      if (body.add?.length) onAdded(result.relationships);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("saveError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="om-people-suggestions" aria-label={t("title")} data-collapsed={collapsed ? "true" : undefined}>
      <header className="om-people-suggestions-head">
        <button type="button" className="om-people-suggestions-toggle" aria-expanded={!collapsed} onClick={toggleCollapsed}>
          {collapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          <strong>{t("title")}</strong>
          <span className="om-people-suggestions-count">{suggestions.length}</span>
        </button>
        {collapsed ? null : <p>{t("description")}</p>}
      </header>
      {collapsed ? null : <>
        <ul className="om-people-suggestions-list">
          {visible.map(person => {
            const lastAt = shortDate(person.lastAt, locale);
            return (
              <li key={person.email} data-picked={picked.has(person.email) ? "true" : undefined}>
                <label>
                  <input type="checkbox" checked={picked.has(person.email)} onChange={() => toggle(person.email)} disabled={busy} />
                  <span className="om-people-suggestions-avatar" aria-hidden="true">{relationshipInitials(person.name)}</span>
                  <span className="om-people-suggestions-who">
                    <strong>{person.name}</strong>
                    <span>{person.email}</span>
                  </span>
                  <span className="om-people-suggestions-counts">
                    {[t("youWrote", { count: person.sent }), person.received ? t("theyWrote", { count: person.received }) : "", lastAt ? t("last", { date: lastAt }) : ""].filter(Boolean).join(" · ")}
                  </span>
                </label>
                <button type="button" className="om-people-suggestions-dismiss" title={t("dismiss")} aria-label={t("dismissPerson", { name: person.name })} disabled={busy} onClick={() => void decide({ dismiss: [person.email] })}>
                  <X size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
        {error ? <p className="om-people-suggestions-error" role="alert">{error}</p> : null}
        <footer className="om-people-suggestions-foot">
          <div>
            <button type="button" className="om-button om-button-quiet om-button-small" disabled={busy} onClick={() => setPicked(allPicked ? new Set() : new Set(suggestions.map(person => person.email)))}>
              {allPicked ? t("clearAll") : t("selectAll")}
            </button>
            {suggestions.length > FIRST_ROWS ? (
              <button type="button" className="om-button om-button-quiet om-button-small" onClick={() => setShowAll(value => !value)}>
                {showAll ? t("showFewer") : t("showMore", { count: suggestions.length - FIRST_ROWS })}
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="om-button om-button-primary om-button-small"
            disabled={busy || picked.size === 0}
            onClick={() => void decide({ add: suggestions.filter(person => picked.has(person.email)).map(person => ({ email: person.email, name: person.name })) })}
          >
            <UserPlus size={15} aria-hidden="true" />
            {picked.size ? t("add", { count: picked.size }) : t("addNone")}
          </button>
        </footer>
      </>}
    </section>
  );
}
