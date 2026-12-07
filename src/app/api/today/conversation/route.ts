import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { resolveTodayReviewConversation } from "@/lib/server/today-review-conversation";
import { isAppLocale } from "@/lib/preferences";
export const runtime="nodejs";
export const POST=withRouteAuth(async(user,request)=>{
  try {
    const body=await request.json();
    if(!body||typeof body!=="object")throw new Error("TODAY_REVIEW_INVALID");
    return NextResponse.json(await resolveTodayReviewConversation(user.id,body.target,isAppLocale(body.locale)?body.locale:"en"),{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    const code=error instanceof Error?error.message:"";
    const status=code==="TODAY_REVIEW_INVALID"||error instanceof SyntaxError?400:code==="TODAY_REVIEW_NOT_FOUND"?404:503;
    return NextResponse.json({error:status===400?"Invalid review item.":status===404?"Review item not found.":"Could not open the conversation. Please retry."},{status});
  }
},{bearer:true});
