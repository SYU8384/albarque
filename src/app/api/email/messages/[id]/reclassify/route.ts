import { NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { reclassifyRoutedEmailMessage } from "@/lib/server/email-commands";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  return NextResponse.json({ message: await reclassifyRoutedEmailMessage(user.id, id) });
}, { mappers: [emailApiErrorResponse] });
