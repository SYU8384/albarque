import { NextRequest, NextResponse } from "next/server";
import { forgetSentEmailLearning, getSentEmailLearningDashboard, updateEmailWritingProfile, updateSentEmailLearningSettings } from "@/lib/server/email-learning";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  return NextResponse.json(await getSentEmailLearningDashboard(user.id));
});

export const PATCH = withRouteAuth(async (user, request: NextRequest) => {
  const input = await request.json() as { enabled?: boolean; styleEnabled?: boolean; acceptPolicy?: boolean; profile?: { language?: string; guidance?: string } };
  if (input.profile) return NextResponse.json(await updateEmailWritingProfile(user.id, String(input.profile.language ?? ""), String(input.profile.guidance ?? "")));
  return NextResponse.json(await updateSentEmailLearningSettings(user.id, input));
});
export const DELETE = withRouteAuth(async (user, request: NextRequest) => {
  const language = request.nextUrl.searchParams.get("language") ?? undefined;
  return NextResponse.json(await forgetSentEmailLearning(user.id, language));
});
