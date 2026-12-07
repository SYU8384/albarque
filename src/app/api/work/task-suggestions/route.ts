import { getSuggestionAnalysisIssue, queueSuggestionReassessments } from "@/lib/server/work-suggestion-reassessment";
import { after, NextRequest, NextResponse } from "next/server";
import { listTaskSuggestionPage, resolveTaskSuggestion } from "@/lib/server/task-suggestions";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";
export const maxDuration = 300;

export const GET = withRouteAuth(async (user, request: NextRequest) => {
  const query = request.nextUrl.searchParams;
  const destination = query.get("destination") ?? "for_you";
  const page = Number(query.get("page") ?? 1);
  if (!["for_you", "consider", "all"].includes(destination) || !Number.isInteger(page) || page < 1) return NextResponse.json({ error: "Invalid suggestion filter." }, { status: 400 });
  const [result, analysisIssue] = await Promise.all([
    listTaskSuggestionPage(user.id, { destination: destination as "for_you" | "consider" | "all", category: query.get("category") ?? "all", page }),
    getSuggestionAnalysisIssue(user.id),
  ]);
  after(async () => {
    try { await queueSuggestionReassessments(user.id); } catch (error) { console.error("[work-suggestions] reassessment scheduling failed", error instanceof Error ? error.name : "unknown"); }
  });
  return NextResponse.json({ ...result, analysisIssue });
});

export const PATCH = withRouteAuth(async (user, request: NextRequest) => {
  const input = (await request.json()) as {
    proposalId?: string;
    mutationId?: string;
    action?: "accept" | "reject";
    expectedUpdatedAt?: string;
    expectedAssessmentAt?: string;
  };
  if (
    !input.proposalId ||
    !input.mutationId ||
    (input.action !== "accept" && input.action !== "reject")
  ) {
    return NextResponse.json({ error: "Invalid task suggestion action." }, { status: 400 });
  }
  const result = await resolveTaskSuggestion(user.id, {
    proposalId: input.proposalId,
    mutationId: input.mutationId,
    action: input.action,
    expectedUpdatedAt: input.expectedUpdatedAt,
    expectedAssessmentAt: input.expectedAssessmentAt,
  });
  return NextResponse.json({ packet: result.packet, taskSync: result.taskSync ?? [] });
});
