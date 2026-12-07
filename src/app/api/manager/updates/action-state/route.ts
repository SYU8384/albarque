import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {readSharedUpdateActions,hiddenUpdateNews} from "@/lib/server/shared-update-actions";
export const runtime="nodejs";
/** A bounded read-only batch lookup. IDs never authorize actions or cross-owner reads. */
export const GET=withRouteAuth(async(user,request)=>{
 let body;
 try{body={sourceIds:JSON.parse(request.nextUrl.searchParams.get("sources")??"[]"),messageIds:JSON.parse(request.nextUrl.searchParams.get("messages")??"[]")};}catch{return NextResponse.json({error:"Invalid sources."},{status:400});}
 if(!Array.isArray(body?.sourceIds)||body.sourceIds.length>200||body.sourceIds.some((id:unknown)=>typeof id!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))
  return NextResponse.json({error:"Invalid update sources."},{status:400});
 if(body.messageIds!==undefined&&(!Array.isArray(body.messageIds)||body.messageIds.length>200||body.messageIds.some((id:unknown)=>typeof id!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))))return NextResponse.json({error:"Invalid update messages."},{status:400});
 const [actions,hiddenMessageIds]=await Promise.all([readSharedUpdateActions(user.id,body.sourceIds),hiddenUpdateNews(user.id,body.messageIds??[])]);
 return NextResponse.json({actions,hiddenMessageIds}, {headers:{"Cache-Control":"no-store"}});
});
