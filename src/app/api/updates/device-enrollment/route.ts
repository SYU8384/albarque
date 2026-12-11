import { buildMaintenanceResponse } from "@/lib/maintenance";
import {NextRequest,NextResponse} from "next/server";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {encryptSecret} from "@/lib/server/secret-crypto";
import {deviceHash} from "@/lib/server/updates-notifications";
import {updateData} from "@/lib/server/connected-updates";
export const runtime="nodejs";
const uuid=/^[a-f0-9-]{36}$/i;
// Auth: checks the one-time enrollment secret against its stored hash.
// nosemgrep: albarque-api-route-without-route-auth
export async function POST(request:NextRequest){
  const maintenance = buildMaintenanceResponse(request);
  if (maintenance) return maintenance;
 const b=await request.json().catch(()=>null);
 if(!b||!uuid.test(b.id)||typeof b.secret!=="string"||!/^[\w-]{43}$/.test(b.secret)||typeof b.token!=="string"||b.token.length<30||b.token.length>4096||typeof b.refreshSecret!=="string"||!/^[\w-]{43}$/.test(b.refreshSecret))return NextResponse.json({error:"Invalid enrollment."},{status:400});
 const id=await updateData(createSupabaseAdmin().rpc("om_redeem_update_enrollment",{p_id:b.id,p_secret_hash:deviceHash(b.secret),p_address_hash:deviceHash("fcm:"+b.token),p_encrypted:encryptSecret(b.token),p_refresh_hash:deviceHash(b.refreshSecret)}));
 return id?NextResponse.json({id}):NextResponse.json({error:"Enrollment expired or already used."},{status:403});
}
