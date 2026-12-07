import { NextRequest, NextResponse } from "next/server";
import { runAgentWorkflow } from "@/lib/server/agent-invocation";
import { applyMemoryTopicMutations } from "@/lib/server/canonical-memory";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = await request.json();
  const instruction =
    typeof payload.instruction === "string"
      ? payload.instruction.trim().slice(0, 2400)
      : "";
  if (!instruction) {
    return NextResponse.json(
      { error: "Tell your manager what to remember, change, or forget." },
      { status: 400 },
    );
  }

  const answer = await runAgentWorkflow(user.id, {
    mode: "manage_memory",
    userMessage: instruction,
  });

  if (answer.error) {
    throw new Error(answer.reply || "Could not organize memory right now.");
  }
  const changes = await applyMemoryTopicMutations(
    user.id,
    answer.memoryTopicMutations ?? [],
  );
  return NextResponse.json({
    message: answer.reply,
    changes: changes.map(({ entry, before, kind }) => ({
      id: entry.id,
      kind,
      title: entry.topicTitle ?? "Memory",
      undo: before
        ? {
            bodyMd: before.bodyMd,
            topicTitle: before.topicTitle,
            status: before.status,
          }
        : { status: "deleted" },
    })),
  });
});
