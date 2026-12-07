import { defaultUpdatesPreferences, parseUpdatesPreferences, updatesMode } from "@/lib/updates-policy";
import { canRunAiJob } from "./ai-capabilities";
import { reconcileConnectedUpdateSources } from "./connected-updates";
import { updateData, type ConnectedSettings } from "./connected-update-source";
import { createSupabaseAdmin } from "./supabase-admin";

type Discovery = { kind: "page"; scanned: number } | { kind: "reconcile"; owner: string; token: string; windowEnd: string };

export function separateConnectedUpdatesDiscovery() {
 return process.env.ALBARQUE_CONNECTED_UPDATES_SEPARATE_ASSESSMENT==="true"
  && process.env.ALBARQUE_CONNECTED_UPDATES_SEPARATE_DISCOVERY==="true";
}
export function connectedUpdatesBackfillsAvailable() {
 return separateConnectedUpdatesDiscovery() && updatesMode()!=="off"
  && process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true";
}

export async function processConnectedDiscovery(db=createSupabaseAdmin()) {
 const mode=updatesMode();
 if(mode==="off")return {mode};
 const multi=process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL==="true";
 const errors:string[]=[];
 let normalPages=0, scanned=0, reconciled=0;
 try {
  for(let page=0;page<2;page++){
   const next=await updateData<Discovery>(db.rpc("om_discover_connected_updates",{p_multi:multi}));
   if(!next)break;
   if(next.kind==="page"){
    normalPages++;
    scanned+=next.scanned;
    continue;
   }
   let completed=false, scanError:string|null=null;
   try {
    const settings=await updateData<ConnectedSettings>(db.from("manager_proactive_settings").select("*")
     .eq("user_id",next.owner).maybeSingle());
    if(settings && !settings.paused && await canRunAiJob(next.owner,next.windowEnd,db)){
     const connected_preferences=parseUpdatesPreferences(settings.connected_preferences)??defaultUpdatesPreferences;
     scanError=await reconcileConnectedUpdateSources({...settings,connected_preferences},db);
     completed=true;
    }
   }catch{
    errors.push("source_reconciliation_unavailable");
   }
   const settled=await updateData<boolean>(db.rpc("om_finish_connected_discovery",{
    p_owner:next.owner,p_token:next.token,p_completed:completed,p_error:scanError,
   }));
   if(!settled)errors.push("source_reconciliation_lease_lost");
   else if(completed)reconciled++;
   break;
  }
 } catch {
  errors.push("source_discovery_unavailable");
 }
 let backfill: {pages:number;scanned:number}|null=null;
 if(multi)try{
  backfill=await updateData(db.rpc("om_discover_connected_backfill"));
 }catch{
  errors.push("backfill_discovery_unavailable");
 }
 return {mode,normalPages,scanned,reconciled,backfill,errors};
}
