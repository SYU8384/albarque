import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { CalendarAnalysisError } from "@/lib/server/calendar-analysis-events";
import { deleteScheduleOccurrence, savedScheduleDeletionReview, scheduleDeletionReview } from "@/lib/server/schedule-deletion-review";
export const runtime = "nodejs";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const options = {mappers:[(error:unknown) => error instanceof CalendarAnalysisError ? error.status : undefined]};
export const GET = withRouteAuth(async (user, request) => {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!uuid.test(id)) return NextResponse.json({error:"Invalid review."},{status:400});
  const eventIds = request.nextUrl.searchParams.getAll("eventId");
  if (eventIds.length > 24 || eventIds.some(eventId => !eventId || eventId.length > 1031)) {
    return NextResponse.json({error:"Invalid occurrences."},{status:400});
  }
  const result = request.nextUrl.searchParams.get("view") === "saved"
    ? await savedScheduleDeletionReview(user.id,id)
    : await scheduleDeletionReview(user.id,id,undefined,eventIds.length ? eventIds : undefined);
  return NextResponse.json(result,{headers:{"Cache-Control":"private, no-store"}});
},options);
export const POST = withRouteAuth(async (user, request) => {
  const id = request.nextUrl.searchParams.get("id") ?? "", body = await request.json().catch(() => null);
  if (!uuid.test(id) || !body) return NextResponse.json({error:"Invalid review."},{status:400});
  return NextResponse.json(await deleteScheduleOccurrence(user.id,id,body),{headers:{"Cache-Control":"private, no-store"}});
},options);
