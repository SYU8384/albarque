import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { connectedSettings, saveConnectedSettings } from "@/lib/server/connected-updates";
import { parseUpdatesPreferences, updatesMode } from "@/lib/updates-policy";
import { pushReadiness } from "@/lib/server/updates-notifications";
export const runtime="nodejs";
export const GET=withRouteAuth(async user=>{
 const s=await connectedSettings(user.id);
 return NextResponse.json({preferences:s.connected_preferences,mode:updatesMode(),push:pushReadiness()});
});
export const PATCH=withRouteAuth(async(user,request:NextRequest)=>{
 const p=parseUpdatesPreferences(await request.json().catch(()=>null));
 if(!p)return NextResponse.json({error:"Invalid Updates preferences."},{status:400});
 const s=await saveConnectedSettings(user.id,p);
 return NextResponse.json({preferences:s.connected_preferences});
});
