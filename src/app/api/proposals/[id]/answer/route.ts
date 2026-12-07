import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {answerContactProposal} from "@/lib/server/contact-reconciliation";
export const runtime="nodejs";
export const maxDuration=90;
export const POST=withRouteAuth(async(user,request:NextRequest,context:{params:Promise<{id:string}>})=>{
 const {id}=await context.params;
 try{return NextResponse.json({receipt:await answerContactProposal(user.id,id,await request.json())});}
 catch(error){const message=error instanceof Error?error.message:"Contact answer failed";return NextResponse.json({error:message},{status:message.includes("INVALID")?400:message.includes("STALE")||message.includes("CONFLICT")?409:503});}
});