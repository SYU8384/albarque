"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

type SyncStatus = "healthy" | "delayed" | "retrying" | "reauth_required" | "not_connected";

export function GmailSyncStatus({ status, lastSuccessfulSyncLabel, busy, connected, onSync, onRecovered }: {
  status?: SyncStatus;
  lastSuccessfulSyncLabel: string;
  busy: boolean;
  connected: boolean;
  onSync: () => void;
  onRecovered?: () => void;
}) {
  const { mailAccounts: mailApi } = useProductTransport();
  const [open, setOpen] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [recoveryDone, setRecoveryDone] = useState(false);
  const recoveryRef = useRef<{cursor?:string;cutoff?:string;scanned:number;updated:number;unavailable:number}>({scanned:0,updated:0,unavailable:0});
  const pauseRef = useRef(false);
  const waitingRef = useRef(false);
  const recoveryBusyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => { pauseRef.current=true;abortRef.current?.abort(); }, []);
  async function recoverNames() {
    if (recoveryBusyRef.current) return;
    recoveryBusyRef.current=true;pauseRef.current=false;setRecovering(true);
    abortRef.current=new AbortController();
    let rateLimitRetries=0;
    try {
      do {
        const current = recoveryRef.current;
        const response = await mailApi.recoverGmailSenders({cursor:current.cursor,cutoff:current.cutoff},abortRef.current.signal);
        if (response.status===429 && rateLimitRetries++<10) {
          const cooldown=(response.ok?{}:response.body) as {retryAfterMs:number};
          setRecoveryMessage(`${current.updated} names recovered; waiting for Gmail. Retrying automatically…`);
          const delay=Number.isFinite(cooldown.retryAfterMs) ? Math.max(1000,Math.min(cooldown.retryAfterMs,300_000)) : 60_000;
          waitingRef.current=true;
          for(let remaining=delay;remaining>0&&!pauseRef.current;remaining-=30_000) {
            await new Promise<void>(resolve=>{
              const signal=abortRef.current!.signal;
              const finish=()=>{clearTimeout(timer);signal.removeEventListener("abort",finish);resolve();};
              const timer=setTimeout(finish,Math.min(remaining,30_000));
              signal.addEventListener("abort",finish,{once:true});
            });
          }
          waitingRef.current=false;
          if (pauseRef.current) setRecoveryMessage(`${current.updated} names recovered; recovery paused.`);
          continue;
        }
        if (!response.ok) throw new Error("Recovery paused. Check Gmail access, then resume.");
        rateLimitRetries=0;
        const batch = response.value;
        recoveryRef.current={cursor:batch.nextCursor ?? undefined,cutoff:batch.cutoff,scanned:current.scanned+batch.scanned,updated:current.updated+batch.updated,unavailable:current.unavailable+batch.unavailable};
        const total=recoveryRef.current;
        setRecoveryMessage(`${total.updated} names recovered; ${total.scanned} messages checked${total.unavailable ? `; ${total.unavailable} unavailable in Gmail` : ""}. ${batch.done ? "Complete." : pauseRef.current ? "Paused." : "Recovering…"}`);
        if (batch.done) {setRecoveryDone(true);break;}
      } while (!pauseRef.current);
      onRecovered?.();
    } catch (error) {
      if (!abortRef.current.signal.aborted) {setRecoveryMessage(error instanceof Error ? error.message : "Recovery paused. Resume to retry.");onRecovered?.();}
    } finally {recoveryBusyRef.current=false;setRecovering(false);}
  }
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panelId = useId();
  const label = status === "reauth_required" ? "Reconnect required"
    : busy ? "Syncing…"
    : status === "retrying" ? "Retrying automatically"
    : status === "delayed" ? "Catching up"
    : status === "healthy" ? "Up to date"
    : status === "not_connected" || !connected ? "Not connected"
    : "Status unavailable";

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  return (
    <div
      className="om-gmail-sync-status"
      ref={rootRef}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="om-button om-button-secondary om-inbox-quick-action om-gmail-sync-trigger"
        aria-label={`Gmail sync status: ${label}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        title={`Gmail: ${label}`}
        data-status={status}
        onClick={() => setOpen((current) => !current)}
      >
        <RefreshCw size={14} aria-hidden="true" />
        Gmail
        {status === "delayed" || status === "retrying" || status === "reauth_required" || busy ? (
          <span className="om-gmail-sync-dot" aria-hidden="true" />
        ) : null}
      </button>
      {open ? (
        <section
          ref={panelRef}
          id={panelId}
          className="om-gmail-sync-panel"
          role="dialog"
          aria-label="Gmail sync details"
          tabIndex={-1}
        >
          <h2>Gmail sync</h2>
          <p role="status">{label}</p>
          <p>Last successful sync: {lastSuccessfulSyncLabel}.</p>
          {status === "retrying" ? <p>Albarque will retry automatically.</p> : null}
          {status === "delayed" ? <p>Albarque is checking this mailbox automatically.</p> : null}
          {status === "reauth_required" ? <p>Use Reconnect Gmail in the Inbox warning to restore access.</p> : null}
          <button
            type="button"
            className="om-button om-button-secondary"
            disabled={busy || !connected || status === "not_connected" || status === "reauth_required"}
            onClick={() => {
              // Keep keyboard focus in the popover when Sync now becomes disabled.
              panelRef.current?.focus();
              onSync();
            }}
          >
            {busy ? "Syncing Gmail…" : "Sync now"}
          </button>
          {onRecovered ? (
            <div>
              <p>Restore original sender names from Gmail.</p>
              {recoveryMessage ? <p aria-live="polite">{recoveryMessage}</p> : null}
              <button type="button" className="om-button om-button-secondary"
                disabled={!connected || status === "not_connected" || status === "reauth_required" || recoveryDone}
                onClick={() => {if (recovering) {pauseRef.current=true;if(waitingRef.current) abortRef.current?.abort();setRecoveryMessage("Pausing after this batch…");} else {void recoverNames();}}}>
                {recovering ? "Pause recovery" : recoveryDone ? "Names recovered" : recoveryMessage ? "Resume sender recovery" : "Recover sender names"}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
