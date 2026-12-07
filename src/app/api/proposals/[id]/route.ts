import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { mutationDestination } from "@/lib/contextual-review";
import { NextRequest, NextResponse } from "next/server";
import { getReviewPacket, reviewApiErrorResponse, updateReviewPacket } from "@/lib/server/review-store";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user, _request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const proposal = await getReviewPacket(user.id, id);
  return NextResponse.json({
    proposal,
    packet: proposal,
  });
}, { mappers: [reviewApiErrorResponse] });

export const PATCH = withRouteAuth(async (user, request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = await request.json();
  if (body.destination) {
    if(!["relationships","work","knowledge","inbox"].includes(body.destination)||!body.expectedUpdatedAt)return NextResponse.json({error:"A valid review destination and version are required."},{status:400});
    const packet = await getReviewPacket(user.id,id);
    const ids = body.selectedMutationIds ?? [];
    if (ids.some((selected:string) => !packet.mutations.some(m=>m.id===selected && mutationDestination(m.kind)===body.destination))) return NextResponse.json({error:"Review only the displayed suggestions."},{status:400});
    if(body.action === "update_selection") body.selectedMutationIds=[...ids,...packet.selectedMutationIds.filter(selected=>packet.mutations.some(m=>m.id===selected && mutationDestination(m.kind)!==body.destination))];
    if(body.action === "reject" && body.destination === "knowledge") {
      if(!body.expectedUpdatedAt)return NextResponse.json({error:"A review version is required."},{status:400});
      const db=createSupabaseAdmin();const {error}=await db.rpc("om_dismiss_knowledge_review",{p_user_id:user.id,p_id:id,p_expected:body.expectedUpdatedAt});if(error)return NextResponse.json({error:"Review changed. Reopen it and try again."},{status:409});
      return NextResponse.json({proposal:await getReviewPacket(user.id,id),calendarSync:[]});
    }
  }
  const result = await updateReviewPacket(user.id, id, body, undefined, { mutationOnly: Boolean(body.destination && body.selectedMutationIds?.length) || body.mutationOnly === true, contextual: Boolean(body.destination) });
  return NextResponse.json({
    ...result,
    proposal: result.packet,
  });
}, { mappers: [reviewApiErrorResponse] });
