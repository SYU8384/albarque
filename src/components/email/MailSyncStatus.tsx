"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { startBackoffPolling } from "@/lib/visible-polling";
import { useEffect, useId, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { RefreshCw } from "lucide-react";
import type { MailAccount } from "@/lib/email-accounts";

export function MailSyncStatus({ accounts, selectedIds, error, refresh, onSynced, issuesOnly = false }: {
  issuesOnly?: boolean;
  accounts: MailAccount[]; selectedIds: string[]; error: boolean;
  refresh: (signal?: AbortSignal) => Promise<void>; onSynced: () => void;
}) {
  const { mailAccounts: mailApi } = useProductTransport();
  const locale = useLocale(), t = (cn: string, en: string, ja: string) => locale === "ja" ? ja : locale === "zh-CN" ? cn : en;
  const [open,setOpen]=useState(false), [busy,setBusy]=useState(false), [failure,setFailure]=useState(false), [now,setNow]=useState(Date.now);
  const root=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null), panel=useRef<HTMLElement>(null);
  const controller=useRef<AbortController | null>(null), panelId=useId();
  const shown=selectedIds.length?accounts.filter(a=>selectedIds.includes(a.id)):accounts;
  const active=shown.filter(a=>a.enabled!==false && a.status==="connected");
  const needsReconnect=shown.some(a=>a.enabled!==false && a.status!=="connected");
  const lastCheck=active.map(a=>a.last_sync_at?Date.parse(a.last_sync_at):0);
  const label=error?t("状态暂不可用","Status unavailable","状態を取得できません"):needsReconnect?t("需要重新连接","Reconnect required","再接続が必要"):
    active.some(a=>a.last_error)?t("正在重试","Retrying","再試行中"):
    !active.length?t("未启用邮箱","No active accounts","有効なアカウントがありません"):
    lastCheck.some(time=>!time)?t("等待首次同步","Awaiting first check","初回の確認を待機中"):
    lastCheck.some(time=>now-time>10*60000)?t("同步有延迟","Checks delayed","確認が遅れています"):t("最近已检查","Checked recently","確認済み");
  useEffect(()=>{
    const abort=new AbortController();
    const wake=()=>{if(!document.hidden){setNow(Date.now());void refresh(abort.signal);}};
    const stopPolling=startBackoffPolling(60000,wake);
    window.addEventListener("focus",wake);document.addEventListener("visibilitychange",wake);
    return()=>{abort.abort();stopPolling();window.removeEventListener("focus",wake);document.removeEventListener("visibilitychange",wake);};
  },[refresh]);
  useEffect(()=>()=>controller.current?.abort(),[]);
  useEffect(()=>{
    if(!open)return;
    const dismiss=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    document.addEventListener("pointerdown",dismiss);return()=>document.removeEventListener("pointerdown",dismiss);
  },[open]);
  async function sync(){
    if(busy)return;const abort=new AbortController();controller.current=abort;setBusy(true);setFailure(false);panel.current?.focus();
    let failed=false;
    try{
      for(const account of active){
        if(abort.signal.aborted)break;
        try {
          const response=await mailApi.sync(account.id,abort.signal);
          if(!response.ok)failed=true;
        } catch { failed=true; }
      }
    }catch{failed=true;}
    finally{if(!abort.signal.aborted){
      try { await refresh(abort.signal); } catch { failed=true; }
      if(!abort.signal.aborted){setNow(Date.now());setFailure(failed);setBusy(false);onSynced();}
    }}
  }
  const hasSyncIssue = error || needsReconnect || active.some(a => a.last_error) ||
    lastCheck.some(time => time > 0 && now - time > 10 * 60000);
  if (issuesOnly && !hasSyncIssue && !open) return null;

  return <div className="om-gmail-sync-status" ref={root} onKeyDown={event=>{
    if(event.key==="Escape" && open){event.preventDefault();setOpen(false);trigger.current?.focus();}
  }}>
    <button ref={trigger} type="button" className="om-button om-button-secondary om-gmail-sync-trigger" aria-label={`${t("邮箱同步状态","Mail sync status","メールの同期状況")}: ${label}`} aria-expanded={open} aria-controls={open?panelId:undefined} aria-haspopup="dialog" onClick={()=>setOpen(!open)}>
      <RefreshCw size={14} aria-hidden="true"/>{busy?t("正在同步…","Syncing…","同期中…"):t("邮箱同步","Mail sync","メール同期")}
    </button>
    {open && <section ref={panel} tabIndex={-1} id={panelId} role="dialog" aria-label={t("邮箱同步详情","Mail sync details","メール同期の詳細")} className="om-gmail-sync-panel">
      <h2>{t("邮箱同步","Mail sync","メール同期")}</h2><p role="status">{label}</p>
      {shown.map(account=><div key={account.id}><strong>{account.email}</strong><p>{account.enabled===false?t("已暂停","Paused","一時停止中"):account.status!=="connected"?t("需要重新连接","Reconnect required","再接続が必要"):
        account.last_error?t("同步失败，将自动重试","Check failed; automatic retry pending","確認できませんでした。自動で再試行します"):
        account.last_sync_at?`${t("最近成功检查","Last successful check","前回の確認成功")}: ${new Date(account.last_sync_at).toLocaleString(locale)}`:t("等待首次同步","Awaiting first check","初回の確認を待機中")}</p></div>)}
      {error && <p role="alert">{t("无法更新同步状态，显示的数据可能已过期。","Unable to refresh sync status; displayed records may be outdated.","同期状況を更新できませんでした。表示されている情報が古い可能性があります。")}</p>}
      {failure && <p role="alert">{t("部分邮箱无法完成同步，请重试或检查邮箱设置。","Some accounts could not sync. Retry or check account settings.","一部のアカウントを同期できませんでした。再試行するか、アカウント設定をご確認ください。")}</p>}
      <button type="button" className="om-button om-button-secondary" disabled={busy||!active.length} onClick={()=>void sync()}>{busy?t("正在同步…","Syncing…","同期中…"):t("立即同步","Sync now","今すぐ同期")}</button>
    </section>}
  </div>;
}
