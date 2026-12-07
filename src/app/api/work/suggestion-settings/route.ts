import { NextRequest, NextResponse } from "next/server";
import { getSuggestionPreferences, getSuggestionView, saveSuggestionVisibility, type SuggestionVisibilityCommand, saveSuggestionPreference, type SuggestionPreferenceCommand } from "@/lib/server/work-suggestion-store";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const GET = withRouteAuth(async (user) => {
  const [preferences, view] = await Promise.all([getSuggestionPreferences(user.id), getSuggestionView(user.id)]);
  return NextResponse.json({ preferences, ...view });
}, { fallback: { status: 500, message: (error) => error instanceof Error ? error.message : "Could not load suggestion settings." } });
export const PUT = withRouteAuth(async (user, request: NextRequest) => {
  const input = await request.json() as SuggestionPreferenceCommand | SuggestionVisibilityCommand;
  const result = input.scope === "visibility" ? await saveSuggestionVisibility(user.id, input) : await saveSuggestionPreference(user.id, input);
  return NextResponse.json(result);
}, { fallback: { status: 400, message: (error) => error instanceof Error ? error.message : "Could not save suggestion settings." } });
