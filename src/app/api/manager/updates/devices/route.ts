import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createAndroidEnrollment,deviceHash,registerWebDevice,validWebSubscription,pushReadiness} from "@/lib/server/updates-notifications";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {updateData} from "@/lib/server/connected-updates";
export const runtime="nodejs";
export const POST=withRouteAuth(async(user,request:NextRequest)=>{
 const body=await request.json().catch(()=>null);
 if(body?.transport==="fcm"){
  if(!pushReadiness().fcm)return NextResponse.json({error:"Android notifications are not configured."},{status:503});
  return NextResponse.json(await createAndroidEnrollment(user.id));
 }
 if(body?.transport!=="webpush"||!validWebSubscription(body.subscription))return NextResponse.json({error:"Invalid push subscription."},{status:400});
 if(!pushReadiness().webpush)return NextResponse.json({error:"Browser notifications are not configured."},{status:503});
 return NextResponse.json(await registerWebDevice(user.id,body.subscription));
});
export const DELETE=withRouteAuth(async(user,request:NextRequest)=>{
 const body=await request.json().catch(()=>null);
 const db=createSupabaseAdmin();
 if(body?.all===true)await updateData(db.from("manager_update_devices").update({active:false}).eq("user_id",user.id));
 else if(typeof body?.endpoint==="string")await updateData(db.from("manager_update_devices").update({active:false}).eq("user_id",user.id).eq("address_hash",deviceHash("webpush:"+body.endpoint)));
 else return NextResponse.json({error:"Specify the enrolled device."},{status:400});
 return NextResponse.json({ok:true});
});
