import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {requireAiAccess} from "@/lib/server/ai-capabilities";
import {searchAgentMemoryDetailed} from "@/lib/server/agent-memory";
export const runtime="nodejs";
export const GET=withRouteAuth(async(user,request:NextRequest)=>{
 await requireAiAccess(user.id);const query=request.nextUrl.searchParams.get("query")??"";
 if(!query.trim()||query.length>2000)return NextResponse.json({error:"Invalid memory search."},{status:400});
 return NextResponse.json(await searchAgentMemoryDetailed(user.id,query));
},{bearer:true,fallback:{message:"Memory search is temporarily unavailable."}});
