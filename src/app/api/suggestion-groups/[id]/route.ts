import {NextRequest, NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {decideSuggestionGroup, SuggestionIdentityChangedError} from "@/lib/server/suggestion-identity";
export const runtime = "nodejs";
export const POST = withRouteAuth(async (user, request: NextRequest, context: {params: Promise<{id: string}>}) => {
  const {id} = await context.params;
  return NextResponse.json(await decideSuggestionGroup(user.id, id, await request.json(), createSupabaseAdmin()));
}, {mappers: [(error: unknown) => error instanceof SuggestionIdentityChangedError ? {status: 409, body: {error: error.message}} : undefined]});
