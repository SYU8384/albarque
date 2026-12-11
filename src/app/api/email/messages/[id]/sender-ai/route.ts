import { NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { readSenderWithAi } from "@/lib/server/email-sender-ai";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

/** "Read mail from this sender with AI", for the sender of this message. */
export const POST = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json(await readSenderWithAi(user.id, id));
}, { mappers: [emailApiErrorResponse] });
