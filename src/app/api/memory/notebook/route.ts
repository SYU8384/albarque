import { NextRequest, NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { editNotebook, getNotebookState } from "@/lib/server/memory-notebook";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
export const runtime = "nodejs";
const mappers = [(error: unknown) => error instanceof Error && /MEMORY_STALE/.test(error.message) ? 409 : error instanceof Error && /MEMORY_INVALID|MEMORY_FIXED/.test(error.message) ? 400 : undefined];
export const PATCH = withRouteAuth(async (user, request: NextRequest) => {
 const payload = await request.json();
 await editNotebook(user.id, payload.expectedRevision, payload.edit ?? {});
 return NextResponse.json({ notebook: await getNotebookState(user.id) });
}, { mappers });
import { requireAiAccess } from "@/lib/server/ai-capabilities";
export const POST = withRouteAuth(async (user) => {
 await requireAiAccess(user.id);
 const { error } = await createSupabaseAdmin().rpc("om_request_memory_reconciliation", { p_user_id: user.id });
 if(error) throw new Error(error.message);
 return NextResponse.json({ queued: true });
});
