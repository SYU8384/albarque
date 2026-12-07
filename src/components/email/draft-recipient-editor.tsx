"use client";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { RecipientInput, toComposeRecipients, type ComposeRecipient } from "@/components/manager-workspace/inbox/recipient-input";
import { useRecipientSuggestions } from "@/components/manager-workspace/inbox/use-recipient-suggestions";
import type { PendingEmailDraft } from "@/lib/types";
import type { DraftRecipientUpdate } from "@/lib/email-draft-recipients";
import "./draft-recipient-editor.css";

export type DraftRecipientEditorHandle = { snapshot: () => DraftRecipientUpdate };
export type ReplyRecipientSource = { sender: string; recipients: string[]; cc?: string[]; bcc?: string[] };

export const DraftRecipientEditor = forwardRef<DraftRecipientEditorHandle, {
  draft: PendingEmailDraft;
  source?: ReplyRecipientSource;
  disabled: boolean;
}> (function DraftRecipientEditor({ draft, source, disabled }, ref) {
  const [to, setTo] = useState(() => toComposeRecipients(draft.toEmails?.length ? draft.toEmails : [draft.toEmail]));
  const [cc, setCc] = useState(() => toComposeRecipients(draft.replyMode === "sender_only" && draft.draftKind !== "forward" && draft.draftKind !== "new" ? [] : draft.ccEmails ?? []));
  const [bcc, setBcc] = useState(() => toComposeRecipients(draft.replyMode === "sender_only" && draft.draftKind !== "forward" && draft.draftKind !== "new" ? [] : draft.bccEmails ?? []));
  const [mode, setMode] = useState(draft.replyMode ?? "reply_all");
  const [ccVisible, setCcVisible] = useState(cc.length > 0);
  const [bccVisible, setBccVisible] = useState(bcc.length > 0);
  const [resetEpoch, setResetEpoch] = useState(0);
  const toFlush = useRef<(() => ComposeRecipient[]) | null>(null);
  const ccFlush = useRef<(() => ComposeRecipient[]) | null>(null);
  const bccFlush = useRef<(() => ComposeRecipient[]) | null>(null);
  const { suggestions, onSearch } = useRecipientSuggestions(
    draft.ownerId ?? "", draft.accountId, Boolean(draft.ownerId) && !disabled,
  );
  const modeRef = useRef(mode);
  modeRef.current = mode;
  function change(setter: (value: ComposeRecipient[]) => void, next: ComposeRecipient[]) {
    setter(next);
    modeRef.current = "custom";
    setMode("custom");
  }
  useImperativeHandle(ref, () => ({ snapshot() {
    const toEmails = (toFlush.current?.() ?? to).map(item => item.email);
    const ccEmails = (ccFlush.current?.() ?? cc).map(item => item.email);
    const bccEmails = (bccFlush.current?.() ?? bcc).map(item => item.email);
    return { toEmails, ccEmails, bccEmails, replyMode: modeRef.current, expectedUpdatedAt: draft.updatedAt };
  }}));
  function reset(replyMode: "reply_all" | "sender_only") {
    const sender = toComposeRecipients(draft.replyRecipients?.toEmails ?? [source?.sender ?? draft.fromEmail]);
    const excluded = new Set([...sender.map(item => item.email), ...toComposeRecipients([draft.senderEmail ?? "", ...(source?.bcc ?? [])]).map(item => item.email)]);
    const participants = toComposeRecipients(draft.replyRecipients?.ccEmails ?? [...(source?.recipients ?? []), ...(source?.cc ?? [])]).filter(item => !excluded.has(item.email));
    setResetEpoch(value => value + 1);
    ccFlush.current = null;
    bccFlush.current = null;
    setTo(sender);
    setCc(replyMode === "reply_all" ? participants : []);
    setBcc([]);
    setCcVisible(replyMode === "reply_all" && participants.length > 0);
    setBccVisible(false);
    setMode(replyMode);
    modeRef.current = replyMode;
  }
  const isReply = !draft.draftKind || draft.draftKind === "reply";
  return <fieldset className="email-draft-recipient-editor" aria-label="Draft recipients" disabled={disabled}>
    {isReply ? <div className="segmented-control" role="group" aria-label="Reply recipient mode">
      <button type="button" className={mode === "reply_all" ? "active" : ""} disabled={disabled || (!source && !draft.replyRecipients)} onClick={() => reset("reply_all")}>Reply all</button>
      <button type="button" className={mode === "sender_only" ? "active" : ""} disabled={disabled} onClick={() => reset("sender_only")}>Sender only</button>
    </div> : null}
    <RecipientInput key={`to-${resetEpoch}`} label="To" recipients={to} onChange={next => change(setTo, next)} suggestions={suggestions} onSearch={onSearch} disabled={disabled} flushRef={toFlush} placeholder="Email address" />
    <div className="email-draft-recipient-toggles">
      {!ccVisible ? <button type="button" onClick={() => setCcVisible(true)}>Cc</button> : null}
      {!bccVisible ? <button type="button" onClick={() => setBccVisible(true)}>Bcc</button> : null}
    </div>
    {ccVisible ? <RecipientInput key={`cc-${resetEpoch}`} label="Cc" recipients={cc} onChange={next => change(setCc, next)} suggestions={suggestions} onSearch={onSearch} disabled={disabled} flushRef={ccFlush} /> : null}
    {bccVisible ? <RecipientInput key={`bcc-${resetEpoch}`} label="Bcc" recipients={bcc} onChange={next => change(setBcc, next)} suggestions={suggestions} onSearch={onSearch} disabled={disabled} flushRef={bccFlush} /> : null}
  </fieldset>;
});
