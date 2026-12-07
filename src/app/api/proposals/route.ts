import { NextResponse } from "next/server";
import { buildProposalConversationSummaries, listReviewPackets, reviewApiErrorResponse } from "@/lib/server/review-store";
import { listEmailReplyPackets } from "@/lib/server/email-approvals-source";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  const [proposals, emailReplyPackets] = await Promise.all([
    listReviewPackets(user.id),
    listEmailReplyPackets(user.id)
  ]);
  return NextResponse.json({
    proposals,
    emailReplyPackets,
    conversations: buildProposalConversationSummaries(proposals),
    packets: proposals
  });
}, { mappers: [reviewApiErrorResponse] });
