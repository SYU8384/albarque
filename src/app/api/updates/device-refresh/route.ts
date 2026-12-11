import { buildMaintenanceResponse } from "@/lib/maintenance";
import {NextRequest,NextResponse} from "next/server";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {encryptSecret} from "@/lib/server/secret-crypto";
import {deviceHash} from "@/lib/server/updates-notifications";
import {updateData} from "@/lib/server/connected-updates";
export const runtime="nodejs";
// Auth: checks the device refresh secret against its stored hash.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request:NextRequest){
  const maintenance = buildMaintenanceResponse(request);
  if (maintenance) return maintenance;
 const b=await request.json().catch(()=>null);
 if(typeof b?.id!=="string"||typeof b.secret!=="string"||!/^[\w-]{43}$/.test(b.secret)||typeof b.token!=="string"||b.token.length<30||b.token.length>4096)return NextResponse.json({error:"Invalid device refresh."},{status:400});
 const db=createSupabaseAdmin();
 const d=await updateData(db.from("manager_update_devices").select("id").eq("id",b.id).eq("refresh_hash",deviceHash(b.secret)).eq("transport","fcm").eq("active",true).maybeSingle());
 if(!d)return NextResponse.json({error:"Device is not enrolled."},{status:403});
 await updateData(db.from("manager_update_devices").update({encrypted_address:encryptSecret(b.token),address_hash:deviceHash("fcm:"+b.token),updated_at:new Date().toISOString()}).eq("id",b.id).eq("refresh_hash",deviceHash(b.secret)).eq("active",true));
 return NextResponse.json({ok:true});
}
