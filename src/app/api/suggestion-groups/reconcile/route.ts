import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
export const runtime="nodejs";
export const POST=withRouteAuth(async user=>{
 const {data,error}=await createSupabaseAdmin().rpc("om_refresh_suggestion_review",{p_user_id:user.id});
 if(error)throw new Error(error.message);
 return NextResponse.json(data);
});
