import { NextRequest, NextResponse } from "next/server";
import { createEmailLabel } from "@/lib/server/email-triage-label-policy";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = (await request.json()) as {
    name?: string;
    definition?: string;
    description?: string;
    routingInstructions?: string;
  };

  if (!payload.name?.trim()) {
    return NextResponse.json({ error: "Label name is required." }, { status: 400 });
  }

  const definition = payload.definition?.trim() || payload.routingInstructions?.trim() || payload.description?.trim();
  if (!definition) return NextResponse.json({ error: "Category definition is required." }, { status: 400 });

  const label = await createEmailLabel(user.id, {
    name: payload.name,
    description: definition,
    routingInstructions: definition,
    counterexamples: "",
    applicationMode: "auto",
    defaultPriority: null,
    isPinned: false,
    isHidden: false,
    status: "proposed",
    createdBy: "agent",
    applyToRecent: false
  });

  return NextResponse.json({ label }, { status: 201 });
}, { mappers: [emailApiErrorResponse] });
