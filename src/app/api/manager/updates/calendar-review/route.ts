import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { calendarConsistencyReview, applyCalendarConsistency, prepareCalendarMerge, applyCalendarColor } from "@/lib/server/calendar-consistency-review";
import { CalendarAnalysisError } from "@/lib/server/calendar-analysis-events";
export const runtime="nodejs";
export const maxDuration=120;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const options={mappers:[(error:unknown)=>error instanceof CalendarAnalysisError?error.status:undefined]};
export const GET=withRouteAuth(async(user,request)=>{
  const id=request.nextUrl.searchParams.get("id")??"";
  if(!uuid.test(id))return NextResponse.json({error:"Invalid review."},{status:400});
  return NextResponse.json(await calendarConsistencyReview(user.id,id),{headers:{"Cache-Control":"private, no-store"}});
},options);
export const POST=withRouteAuth(async(user,request)=>{
  const id=request.nextUrl.searchParams.get("id")??"",body=await request.json().catch(()=>null);
  if(!uuid.test(id)||!body)return NextResponse.json({error:"Invalid review."},{status:400});
  if(body.action==="apply_color" || body.action==="keep_color")return NextResponse.json(await applyCalendarColor(user.id,id,body),{headers:{"Cache-Control":"private, no-store"}});
  if(body.action==="prepare")return NextResponse.json(await prepareCalendarMerge(user.id,id,body.locale),{headers:{"Cache-Control":"private, no-store"}});
  return NextResponse.json(await applyCalendarConsistency(user.id,id,body),{headers:{"Cache-Control":"private, no-store"}});
},options);
