"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import type { CanonicalMemoryEntry } from "@/lib/types";
export function MemoryTopicActions({ entry, automatic, busy, onPatch }: { entry: CanonicalMemoryEntry; automatic: boolean; busy: boolean; onPatch: (id: string, patch: Record<string, unknown>, message: string) => Promise<void> }) {
  const t = useTranslations("route.memory.topicActions");
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(entry.bodyMd);
  const [error, setError] = useState("");
  async function apply(patch: Record<string, unknown>) {
    try { setError(""); await onPatch(entry.id, { ...patch, expectedRevision: entry.revision ?? 1 }, t("updated")); setEditing(false); }
    catch (failure) { setError(failure instanceof Error ? failure.message : t("failed")); }
  }
  return <div>
    {automatic ? <p>{t("automatic")}</p> : null}
    {editing ? <div className="om-memory-review-editor"><label htmlFor={`memory-edit-${entry.id}`}>{t("editLabel")}</label><textarea id={`memory-edit-${entry.id}`} className="om-textarea om-memory-review-editor-input" maxLength={1200} rows={4} value={body} disabled={busy} onChange={e => setBody(e.target.value)} /><div className="om-row-actions"><button className="om-button om-button-primary" disabled={busy || !body.trim()} onClick={() => void apply({ bodyMd: body })}>{t("save")}</button><button className="om-button om-button-secondary" disabled={busy} onClick={() => setEditing(false)}>{t("cancel")}</button></div></div>
      : <div className="om-row-actions"><button className="om-button om-button-secondary" disabled={busy} onClick={() => { setBody(entry.bodyMd); setEditing(true); }}>{t("edit")}</button>{automatic ? <button className="om-button om-button-secondary" disabled={busy} onClick={() => void apply({ status: "deleted" })}>{t("undo")}</button> : null}</div>}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
