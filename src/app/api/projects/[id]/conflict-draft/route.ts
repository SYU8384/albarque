import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { generateDraftForEmailMessage, getReplyDraftForMessage } from "@/lib/server/email-drafts";
import { getProjectCorrespondence, projectUuid } from "@/lib/server/project-correspondence";

export const runtime = "nodejs";
export const maxDuration = 120;

export const POST = withRouteAuth(async (user, request, context: {params: Promise<{id: string}>}) => {
  const {id} = await context.params;
  const input = await request.json().catch(() => null);
  if (!projectUuid.test(id) || typeof input?.messageId !== "string" || !projectUuid.test(input.messageId)) {
    return NextResponse.json({error:"Invalid project reply."},{status:400});
  }
  const current = async () => {
    const history = await getProjectCorrespondence(user.id,id,true,{activeOnly:true});
    if (!history || history.unavailableCount || history.emails.some(email => email.fromLinkedConversation) ||
      history.handoff?.conflictReply?.messageId !== input.messageId) return null;
    return history.handoff;
  };
  const handoff = await current();
  if (!handoff) return NextResponse.json({error:"Project correspondence changed. Refresh Today."},{status:409});
  const draft = await getReplyDraftForMessage(user.id,input.messageId) ?? await generateDraftForEmailMessage(user.id,input.messageId,{
    instructions: "Prepare a request to resolve this project conflict. Do not claim any change has been agreed. Project evidence: " + [handoff.status,handoff.nextStep].filter(Boolean).join(" "),
    beforePersist: async () => {
      if (JSON.stringify(await current()) !== JSON.stringify(handoff)) throw new Error("Project correspondence changed.");
    }
  });
  return NextResponse.json({draftId:draft.id,messageId:input.messageId});
});
