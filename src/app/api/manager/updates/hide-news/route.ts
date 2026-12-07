import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {hideUpdateNews} from "@/lib/server/shared-update-actions";
export const runtime="nodejs";
export const POST=withRouteAuth(async(user,request)=>{
 const body=await request.json().catch(()=>null);
 if(typeof body?.messageId!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.messageId))return NextResponse.json({error:"Invalid update."},{status:400});
 const hidden=await hideUpdateNews(user.id,body.messageId);
 return NextResponse.json({hidden},{status:hidden?200:409});
});
