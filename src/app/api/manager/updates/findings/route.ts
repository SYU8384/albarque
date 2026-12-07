import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {updateData,getConnectedUpdateSource} from "@/lib/server/connected-updates";
import type {UpdateEvidenceSource} from "@/lib/updates-policy";
export const runtime="nodejs";
const uuid=/^[a-f0-9-]{36}$/i;
export const GET=withRouteAuth(async(user,request:NextRequest)=>{
 const id=request.nextUrl.searchParams.get("id")??"",index=Number(request.nextUrl.searchParams.get("source"));
 if(!uuid.test(id)||!Number.isInteger(index)||index<0||index>11)return NextResponse.json({error:"Invalid source."},{status:400});
 const db=createSupabaseAdmin();
 const finding=await updateData<{sources:UpdateEvidenceSource[]}>(db.from("manager_update_findings").select("sources").eq("user_id",user.id).eq("id",id).single());
 const source=finding?.sources[index];if(!source)return NextResponse.json({error:"Source unavailable."},{status:404});
 const fresh=await getConnectedUpdateSource(user.id,source.type,source.id,db);
 if(!fresh)return NextResponse.json({error:"Source unavailable."},{status:404});
 return NextResponse.json({title:source.title,body:Object.entries(fresh.document).filter(([k,v])=>v!==null&&v!==""&&!/(?:^id$|_id$|_version$|_revision$|score|references|recipients|^cc$|processed_at)/.test(k)).map(([k,v])=>["title","subject","body_md","text_body","description","notes"].includes(k)?String(v):k.replace(/_/g," ")+": "+String(v)).join("\n\n"),changed:fresh.version!==source.version});
});
export const PATCH=withRouteAuth(async(user,request:NextRequest)=>{
 const b=await request.json().catch(()=>null);
 if(!uuid.test(b?.id??"")||b.action!=="dismiss")return NextResponse.json({error:"Invalid finding action."},{status:400});
 await updateData(createSupabaseAdmin().from("manager_update_findings").update({dismissed_at:new Date().toISOString(),dismissal_reason:"manual"}).eq("user_id",user.id).eq("id",b.id));
 return NextResponse.json({ok:true});
});
