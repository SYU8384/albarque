import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { GmailSenderRecoveryBusyError, GmailSenderRecoveryRateLimitError, recoverGmailSenderNames } from "@/lib/server/gmail-sender-recovery";

export const runtime = "nodejs";
export const maxDuration = 60;

export const POST = withRouteAuth(async (user, request) => {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "cursor" && key !== "cutoff") ||
    (body.cursor !== undefined && (typeof body.cursor !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.cursor))) ||
    (body.cutoff !== undefined && (typeof body.cutoff !== "string" || !Number.isFinite(Date.parse(body.cutoff)) || Date.parse(body.cutoff)>Date.now()))) {
    return NextResponse.json({error:"Invalid recovery cursor or cutoff."},{status:400});
  }
  return NextResponse.json(await recoverGmailSenderNames(user.id,body),{headers:{"Cache-Control":"no-store"}});
}, {
  mappers: [(error) => error instanceof GmailSenderRecoveryRateLimitError
    ? {status:429,body:{error:"Gmail is rate limited. Recovery will retry automatically.",retryAfterMs:error.retryAfterMs}}
    : error instanceof GmailSenderRecoveryBusyError
      ? {status:429,body:{error:"Gmail sync is using this mailbox. Recovery will retry automatically.",retryAfterMs:error.retryAfterMs}}
      : undefined],
  fallback: (error) => {
    console.error("[gmail-sender-recovery] batch failed:", error instanceof Error ? error.message : "Unknown recovery failure");
    return NextResponse.json({error:"Sender recovery could not finish this batch. Check Gmail access and resume."},{status:502});
  }
});
