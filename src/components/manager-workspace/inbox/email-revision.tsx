"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { localizedCopy } from "@/lib/preferences";
import { useLocale } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";

export function EmailRevision({ text, onApply, disabled, managerName }: { text: string; onApply: (value: string) => void; disabled?: boolean; managerName?: string }) {
  const { emailTools } = useProductTransport();
  const locale = useLocale();
  const request = useRef<AbortController | null>(null);
  const activeInstructions = useRef("");
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [revision, setRevision] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRevision("");
    setError("");
    setBusy(false);
    if (!text.trim()) {
      setInstructionsOpen(false);
      setInstructions("");
      activeInstructions.current = "";
    }
    return () => { request.current?.abort(); request.current = null; };
  }, [text]);

  async function revise(customInstructions = instructions) {
    if (!text.trim()) return;
    const normalized = customInstructions.trim();
    if (request.current && normalized === activeInstructions.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    activeInstructions.current = normalized;
    setInstructionsOpen(true);
    setBusy(true);
    setError("");
    setRevision("");
    try {
      const result = await emailTools.revise(text, controller.signal, normalized || undefined);
      if (controller.signal.aborted) return;
      if (!result.revision?.trim()) throw new Error("No revision was returned. Try again.");
      if (result.revision.trim() === text.trim()) setError("No changes suggested.");
      else setRevision(result.revision);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not revise this message.");
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }

  const labelName = managerName || "AI";
  const samePendingInstructions = busy && instructions.trim() === activeInstructions.current;

  return <>
    {revision ? <div className="om-composer-revision" role="region" aria-label="Suggested revision">
      <strong>Suggested revision</strong>
      <p>{revision}</p>
      <div className="om-row-actions">
        <button type="button" className="om-button om-button-secondary" disabled={disabled} onClick={() => { onApply(revision); setRevision(""); setInstructionsOpen(false); setInstructions(""); activeInstructions.current = ""; }}>Use revision</button>
        <button type="button" className="om-button om-button-quiet" onClick={() => setRevision("")}>Dismiss</button>
      </div>
    </div> : busy ? <p className="om-composer-revision om-draft-progress-status" role="status" aria-live="polite">
      {localizedCopy(
        locale,
        `${managerName || "Manager"} is revising your draft…`,
        `${managerName || "Manager"} 正在修改草稿…`,
        `${managerName || "Manager"} が下書きを修正しています…`,
      )}
    </p> : error ? <p className="om-composer-revision quiet" role="status">{error}</p> : null}
    {instructionsOpen ? <div className="om-draft-request om-revise-request">
      <input
        aria-label="Revision instructions"
        placeholder={localizedCopy(locale, "Optional revision instructions", "可选修改说明", "任意の修正指示")}
        value={instructions}
        disabled={disabled}
        onChange={(event) => setInstructions(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!disabled && text.trim() && !samePendingInstructions) void revise(instructions);
          }
        }}
      />
      <button type="button" className="om-button om-button-secondary om-composer-revise" disabled={disabled || !text.trim() || samePendingInstructions} onClick={() => void revise(instructions)}>
        <Sparkles size={15} aria-hidden="true" /> {samePendingInstructions ? "Revising…" : `Revise with ${labelName}`}
      </button>
      <button
        type="button"
        className="om-button om-button-quiet"
        disabled={disabled}
        onClick={() => {
          request.current?.abort();
          request.current = null;
          activeInstructions.current = "";
          setBusy(false);
          setError("");
          setInstructionsOpen(false);
          setInstructions("");
        }}
      >
        Cancel
      </button>
    </div> : <button type="button" className="om-button om-button-secondary om-composer-revise" disabled={disabled || busy || !text.trim()} onClick={() => void revise("")}>
      <Sparkles size={15} aria-hidden="true" /> {busy ? "Revising…" : `Revise with ${labelName}`}
    </button>}
  </>;
}
