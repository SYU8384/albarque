import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { getAiCapabilities } from "@/lib/server/ai-capabilities";

import { isRoutableLlm } from "@/lib/llm-canonical";
import { requiredLlmCapabilities } from "@/lib/llm-admin";
import { planLlmCandidates } from "@/lib/llm-routing";
import { getLlmSnapshot } from "@/lib/server/llm-admin-store";

export const GET = withRouteAuth(async (user, request) => {
  const { plan, ...ai } = await getAiCapabilities(user.id);
  const workflow = request.nextUrl.searchParams.get("workflow");
  const workflowReady = workflow === "chat" && ai.available && await getLlmSnapshot(true)
    .then(snapshot => planLlmCandidates(snapshot, "chat", undefined, requiredLlmCapabilities("chat"))
      .some(({ connection, model }) => isRoutableLlm(connection.provider, model.model_key)))
    .catch(() => false);
  return NextResponse.json({ ai: workflow === "chat" ? { ...ai, workflowReady } : ai, plan }, { headers: { "Cache-Control": "private, no-store" } });
});