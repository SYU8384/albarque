"use client";

import { useProductTransport } from "@/lib/product-transport/context";
import { useEffect, useState } from "react";
import type { PendingEmailDraft } from "@/lib/types";
import { normalizeEmailDraftingPreferences, resolveReplyStyle } from "@/lib/email-drafting-preferences";
import { detectEmailLanguage } from "@/lib/email-language";
import { isReplySalutation, prepareReplyPresentation, renderReplyPresentation, replyGreeting, normalizeReplyGreeting } from "@/lib/email-reply-presentation";
import { useManagerWorkspace } from "../ManagerWorkspaceProvider";

export function ReplyPresentationEditor({ draft, onSaved }: { draft: PendingEmailDraft; onSaved: (draft: PendingEmailDraft) => void }) {
  const { mailDrafts } = useProductTransport();
  const manager = useManagerWorkspace();
  const preferences = normalizeEmailDraftingPreferences(manager.workspace.emailDraftingPreferences);
  const language = draft.replyLanguage || detectEmailLanguage({text:draft.suggestedReply});
  const address = draft.toEmail.trim().toLowerCase();
  const style = resolveReplyStyle(preferences, language, address);
  const first = replyGreeting(draft.suggestedReply);
  const [greeting,setGreeting] = useState(isReplySalutation(first) ? first : "");
  const [closing,setClosing] = useState(draft.composeSignature?.closingPhrase ?? style.closingPhrase);
  const [name,setName] = useState(draft.composeSignature?.signatureName ?? style.signatureName);
  const [preview,setPreview] = useState<ReturnType<typeof prepareReplyPresentation> | null>(null);
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState("");
  useEffect(() => {setGreeting(isReplySalutation(first)?first:"");setClosing(draft.composeSignature?.closingPhrase ?? style.closingPhrase);setName(draft.composeSignature?.signatureName ?? style.signatureName);setPreview(null);}, [draft.id,draft.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const savedOverride = preferences.senderOverrides?.[address]?.[language];
  function previewChanges(repair: boolean) {
    const full=renderReplyPresentation(draft.suggestedReply,draft.composeSignature);
    const prepared=prepareReplyPresentation(full,preferences,language,address,"",undefined,draft.composeSignature);
    if (repair && prepared.ambiguousSignature) {setPreview(null);setStatus("The existing signature is ambiguous. Edit the draft manually before applying a new signature.");return;}
    if (repair) {
      // Existing content supplies the name; do not invent a salutation for an ambiguous draft.
      setGreeting(replyGreeting(prepared.body));setClosing(prepared.signature.closingPhrase);setName(prepared.signature.signatureName);
    } else {
      prepared.body=greeting.trim() ? normalizeReplyGreeting(prepared.body,greeting.trim(),greeting.trim()) : prepared.body;
      prepared.signature={closingPhrase:closing.trim(),signatureName:name.trim()};
    }
    setPreview(prepared);setStatus("");
  }
  async function applyChanges() {
    if (!preview || busy) return;
    setBusy(true);setStatus("");
    try {
      const result=await mailDrafts.upsertComposeDraft(draft.id,{suggestedReply:preview.body,composeSignature:preview.signature,expectedUpdatedAt:draft.updatedAt});
      if (result.draft) onSaved(result.draft);
      await manager.refreshEmailState();setPreview(null);setStatus("Saved. Review the updated draft before sending.");
    } catch(error) {setStatus(error instanceof Error?error.message:"Could not save changes.");} finally {setBusy(false);}
  }
  async function saveSender(remove=false) {
    setBusy(true);setStatus("");
    try {
      const senders={...preferences.senderOverrides};const profiles={...senders[address]};
      if(remove) delete profiles[language]; else profiles[language]={greeting:greeting.trim(),closingPhrase:closing.trim(),signatureName:name.trim()};
      if(Object.keys(profiles).length) senders[address]=profiles;else delete senders[address];
      await manager.patchWorkspaceSettings({emailDraftingPreferences:{...preferences,senderOverrides:senders}});
      setStatus(remove?"Sender override removed. Future drafts use the language profile.":"Saved for this sender and reply language. This draft is unchanged.");
    } catch(error) {setStatus(error instanceof Error?error.message:"Could not save sender preference.");} finally {setBusy(false);}
  }
  return <details className="om-reply-presentation-editor"><summary>Greeting &amp; signature</summary>
    <p className="quiet">{language.toUpperCase()} · {address}. Edits affect this draft after you review and apply them.</p>
    <label className="om-field">Greeting<input className="om-input" value={greeting} onChange={event=>{setGreeting(event.target.value);setPreview(null);}} /></label>
    <label className="om-field">Closing phrase<input className="om-input" value={closing} onChange={event=>{setClosing(event.target.value);setPreview(null);}} /></label>
    <label className="om-field">Signature name<input className="om-input" value={name} onChange={event=>{setName(event.target.value);setPreview(null);}} /></label>
    <div className="om-row-actions">
      <button className="om-button om-button-secondary om-button-small" type="button" disabled={busy} onClick={()=>previewChanges(false)}>Preview changes</button>
      <button className="om-button om-button-secondary om-button-small" type="button" disabled={busy} onClick={()=>previewChanges(true)}>Fix greeting &amp; signature</button>
      <button className="om-button om-button-secondary om-button-small" type="button" disabled={busy || !name.trim() || !closing.trim() || !greeting.trim()} onClick={()=>void saveSender()}>Save for this sender</button>
      {savedOverride ? <button className="om-button om-button-secondary om-button-small" type="button" disabled={busy} onClick={()=>void saveSender(true)}>Remove sender override</button> : null}
    </div>
    {preview ? <section aria-label="Proposed greeting and signature correction"><pre style={{whiteSpace:"pre-wrap"}}>{renderReplyPresentation(preview.body,preview.signature)}</pre><button className="om-button om-button-secondary om-button-small" type="button" disabled={busy} onClick={()=>void applyChanges()}>Apply to this draft</button><button className="om-button om-button-secondary om-button-small" type="button" disabled={busy} onClick={()=>setPreview(null)}>Cancel</button></section> : null}
    {status ? <p role="status">{status}</p> : null}
  </details>;
}
