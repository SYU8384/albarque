"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { ContextHelp } from "@/components/primitives/ContextHelp";
import {useEffect,useState,useCallback} from "react";
import {RefreshCw} from "lucide-react";
import {useTranslations} from "next-intl";
import { AI_PROVIDER_CHANGED, AiProviderSettings } from "@/components/settings/AiProviderSettings";
import { WebSearchSettings } from "@/components/settings/WebSearchSettings";
import type { AiCapabilities } from "@/lib/ai-capabilities";
type Status=Pick<AiCapabilities,"available"|"reason">&{entitlement:AiCapabilities["entitlement"]|null;canStart:boolean};
/** The status line for each readiness reason. */
const STATUS_TEXT:Record<Status["reason"],string>={ready:"ready",not_entitled:"upgradeRequired",not_connected:"unavailable",key_rejected:"keyRejected",cooling_down:"coolingDown"};
export default function RuntimeSettingsPage(){
  const { app } = useProductTransport();
 const t=useTranslations("settings.runtime");
 const [status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const load=useCallback(async()=>{
  setBusy(true);setError(false);
  try{const response=await app.runtime.status();if(!response.ok)throw new Error("unavailable");setStatus(await response.json());}
  catch{setError(true);setStatus(null);}finally{setBusy(false);}
 },[app]);
 useEffect(()=>{
  const reload=()=>void load();
  reload();
  window.addEventListener(AI_PROVIDER_CHANGED,reload);
  return ()=>window.removeEventListener(AI_PROVIDER_CHANGED,reload);
 },[load]);
 return <div>
  <h2 className="om-section-title">{t("title")}</h2>
  <p className="om-hint" style={{marginBottom:"var(--space-4)"}}>{t("description")}</p>
  <ContextHelp topic="runtime" />
  <div className="om-card">
   <div className="om-settings-card-head">
    <div className="om-object-row-body">
     <h3 className="om-object-row-title">{t("assistance")}</h3>
     <div className="om-object-row-meta" role={error ? "alert" : "status"}>{busy?t("checking"):error?t("loadError"):!status?t("checking"):status.entitlement==="trial_limit_reached"?t("trialLimit"):t(STATUS_TEXT[status.reason]??"unavailable")}</div>
    </div>
    <button type="button" className="om-button om-button-secondary" disabled={busy} onClick={load}><RefreshCw size={14}/>{t("recheck")}</button>
   </div>
   {status?.available?<p className="om-hint" style={{marginTop:"var(--space-3)"}}>{status.canStart?t("backgroundReady"):t("backgroundUnavailable")}</p>:null}
  </div>
  <AiProviderSettings />
  <WebSearchSettings />
 </div>;
}
