"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import "@/components/manager-workspace/updates-highlight.css";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { languageLabel, matchLanguageChoice, SettingsLanguageField, updatesLanguageChoices } from "./SettingsLanguageField";
import { defaultUpdatesPreferences, updateSourceTypes, type UpdatesPreferences } from "@/lib/updates-policy";
export function UpdatesSettings() {
  const { app } = useProductTransport();
 const t=useTranslations("updatesSettings");
 const locale=useLocale();
 const [languageInput,setLanguageInput]=useState<string>();
 const [loadFailed,setLoadFailed]=useState(false);
 const [loadAttempt,retry]=useState(0);
 const [preferences,setPreferences]=useState<UpdatesPreferences>(defaultUpdatesPreferences);
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(""),[saved,setSaved]=useState(false);
 const [push,setPush]=useState<{webpush:boolean;fcm:boolean;desktop?:boolean;publicKey:string|null}>({webpush:false,fcm:false,publicKey:null});
 useEffect(() => {
  const controller = new AbortController();
  app.updatesPreferences.read({ cache: "no-store", signal: controller.signal })
   .then(async response => {
    if (!response.ok) throw new Error();
    return response.json();
   })
   .then(data => {
    if (controller.signal.aborted) return;
    setPreferences(data.preferences);
    setPush(data.push);
    setLoadFailed(false);
    try {
     window.localStorage.setItem("albarque-content-language-mode", data.preferences.languageMode);
    } catch {
     // Ignore storage access errors.
    }
   })
   .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); })
   .finally(() => { if (!controller.signal.aborted) setLoading(false); });
  return () => controller.abort();
 }, [loadAttempt, app]);

 const input = languageInput ?? languageLabel(preferences.language, locale);
 let language = preferences.language;
 if (preferences.languageMode === "designated" && languageInput !== undefined) {
  const name = languageInput.trim();
  language = matchLanguageChoice(name, updatesLanguageChoices, locale) ?? "";
  if (!language && ["chinese", "中文", "中国語"].includes(name.toLowerCase())) language = "zh-CN";
  if (!language && name.length <= 35 && /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(name)) {
   try { language = new Intl.Locale(name).toString(); } catch { /* The field shows validation below. */ }
  }
 }
 function change(p:Partial<UpdatesPreferences>){setPreferences(v=>({...v,...p}));setSaved(false);}
 async function save(){
  if (!language) return;
  setSaving(true);setError("");setSaved(false);
  try {
   const next = { ...preferences, language };
   const response = await app.updatesPreferences.save(next);
   if (!response.ok) throw new Error();
   setPreferences(next);
   setLanguageInput(undefined);
   setSaved(true);
   try {
    window.localStorage.setItem("albarque-content-language-mode", next.languageMode);
   } catch {
    // Ignore storage access errors.
   }
  } catch { setError(t("saveError")); } finally { setSaving(false); }
 }
 async function enrollBrowser(){
  setError("");setSaving(true);
  try{
   if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)||!push.publicKey)throw new Error(t("unsupported"));
   if(await Notification.requestPermission()!=="granted")throw new Error(t("permission"));
   const registration=await navigator.serviceWorker.register("/updates-sw.js",{scope:"/"});
   await navigator.serviceWorker.ready;
   const key=Uint8Array.from(atob(push.publicKey.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
   const subscription=await registration.pushManager.getSubscription()??await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
   const response=await app.devices.register({transport:"webpush",subscription:subscription.toJSON()});
   if(!response.ok){await subscription.unsubscribe();throw new Error(t("saveError"));}
   localStorage.setItem("albarque-updates-device","webpush");setSaved(true);
  }catch(e){setError(e instanceof Error?e.message:t("saveError"));}finally{setSaving(false);}
 }
 async function enrollAndroid(){
  setError("");setSaving(true);
  try{
   const response=await app.devices.register({transport:"fcm"});
   if(!response.ok)throw new Error();
   const e=await response.json();
   localStorage.setItem("albarque-updates-device","fcm");
   window.location.href="albarque://notifications/enroll?id="+encodeURIComponent(e.id)+"&secret="+encodeURIComponent(e.secret);
  }catch{setError(t("saveError"));}finally{setSaving(false);}
 }
 async function disableDevices(){
  setSaving(true);setError("");
  try{const response=await app.devices.remove({all:true});if(!response.ok)throw new Error();
   const registration=await navigator.serviceWorker?.getRegistration("/");await (await registration?.pushManager.getSubscription())?.unsubscribe();setSaved(true);
  }catch{setError(t("saveError"));}finally{setSaving(false);}
 }
 if(loading)return <p role="status">{t("loading")}</p>;
 if (loadFailed) return <section className="om-card">
  <h2 className="om-section-title">{t("title")}</h2>
  <p role="alert">{t("loadError")}</p>
  <button className="om-button om-button-secondary" type="button" onClick={() => {
   setLoading(true);
   retry(current => current + 1);
  }}>{t("retry")}</button>
 </section>;
 return <section aria-labelledby="updates-settings-title" className="om-card updates-settings">
  <h2 id="updates-settings-title" className="om-section-title">{t("title")}</h2><p className="om-hint">{t("description")}</p>
  <fieldset disabled={saving}><legend>{t("sources")}</legend>{updateSourceTypes.map(source=><label key={source} className="om-check-row"><input type="checkbox" checked={preferences.sources.includes(source)} onChange={e=>change({sources:e.target.checked?[...preferences.sources,source]:preferences.sources.filter(s=>s!==source)})}/>{t("source."+source)}</label>)}</fieldset>
  <fieldset disabled={saving}><legend>{t("language")}</legend>
   <label className="om-field-label">{t("languageMode")}<select className="om-select" value={preferences.languageMode} onChange={e=>change({languageMode:e.target.value as UpdatesPreferences["languageMode"]})}>
    <option value="product">{t("product")}</option><option value="source">{t("followSource")}</option><option value="designated">{t("designated")}</option>
   </select></label>
   {preferences.languageMode === "designated" ? <>
    <SettingsLanguageField label={t("designated")} value={input} choices={updatesLanguageChoices} describedBy="updates-language-help"
      onChange={value => { setLanguageInput(value); setSaved(false); }} />
    <p className="om-hint" id="updates-language-help">{t("languageHint")}</p>
    {!language ? <p className="om-hint" role="status">{t("languageInvalid")}</p> : null}
   </> : null}
   <p className="om-hint">{t("history")}</p>
  </fieldset>
  <fieldset disabled={saving}><legend>{t("notifications")}</legend>
   <label className="om-field-label">{t("notifyFor")}<select className="om-select" value={preferences.notifications} onChange={e=>change({notifications:e.target.value as UpdatesPreferences["notifications"]})}><option value="urgent">{t("urgent")}</option><option value="all">{t("all")}</option><option value="off">{t("off")}</option></select></label>
   <div className="updates-quiet-hours"><label className="om-field-label">{t("quietStart")}<input className="om-input" type="time" value={preferences.quietStart} onChange={e=>change({quietStart:e.target.value})}/></label><label className="om-field-label">{t("quietEnd")}<input className="om-input" type="time" value={preferences.quietEnd} onChange={e=>change({quietEnd:e.target.value})}/></label></div>
   <label className="om-check-row"><input type="checkbox" checked={preferences.urgentBypass} onChange={e=>change({urgentBypass:e.target.checked})}/>{t("bypass")}</label>
   <p className="om-hint">{t("privacy")}</p>
  </fieldset>
  <button type="button" className="om-button om-button-primary" disabled={saving || !language} onClick={()=>void save()}>{t("save")}</button>
  {push.desktop?<p className="om-hint">{t("desktop")}</p>:<>
  <div className="updates-device-actions">
   <button type="button" className="om-button om-button-secondary" disabled={saving||!push.webpush} onClick={()=>void enrollBrowser()}>{t("browser")}</button>
   <button type="button" className="om-button om-button-secondary" disabled={saving||!push.fcm} onClick={()=>void enrollAndroid()}>{t("android")}</button>
   <button type="button" className="om-button om-button-secondary" disabled={saving} onClick={()=>void disableDevices()}>{t("disable")}</button>
  </div>
  {!push.webpush&&!push.fcm?<p className="om-hint">{t("unavailable")}</p>:null}</>}
  {error?<p role="alert">{error}</p>:null}{saved?<p role="status">{t("saved")}</p>:null}
 </section>;
}
