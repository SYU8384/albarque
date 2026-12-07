import { after, NextRequest, NextResponse } from "next/server";
import { emailApiErrorResponse } from "@/lib/server/email-api-error";
import { dispatchEmailActionJobs, emailActionTypes, listEmailActionJobStates, processEmailActionJobs, type EmailActionType } from "@/lib/server/email-action-jobs";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

const emailActionTypeSet = new Set<string>(emailActionTypes);
const maxDispatchMessageIds = 100;

export const GET = withRouteAuth(async (user, request: NextRequest) => {
  const messageIdsParam = request.nextUrl.searchParams.get("message_ids");
  const messageIds = messageIdsParam
    ? messageIdsParam.split(",").map((id) => id.trim()).filter(Boolean)
    : undefined;
  return NextResponse.json({ jobs: await listEmailActionJobStates(user.id, messageIds) });
}, { mappers: [emailApiErrorResponse] });

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = (await request.json().catch(() => ({}))) as {
    message_ids?: unknown;
    actions?: unknown;
    instructions?: unknown;
  };

  const messageIds = Array.isArray(payload.message_ids)
    ? payload.message_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const actions = Array.isArray(payload.actions)
    ? payload.actions.filter((action): action is EmailActionType =>
        typeof action === "string" && emailActionTypeSet.has(action))
    : [];

  if (
    messageIds.length === 0 ||
    messageIds.length > maxDispatchMessageIds ||
    !Array.isArray(payload.message_ids) ||
    messageIds.length !== payload.message_ids.length
  ) {
    return NextResponse.json({ error: "message_ids must be an array of 1-100 message ids." }, { status: 400 });
  }
  if (
    actions.length === 0 ||
    !Array.isArray(payload.actions) ||
    actions.length !== payload.actions.length
  ) {
    return NextResponse.json({ error: "actions must be a non-empty array of supported action types." }, { status: 400 });
  }
  const instructions =
    typeof payload.instructions === "string" && payload.instructions.trim().length > 0
      ? payload.instructions
      : undefined;

  const { jobs } = await dispatchEmailActionJobs(user.id, { messageIds, actions, instructions });
  scheduleEmailActionWorkerKick();
  return NextResponse.json({ jobs });
}, { mappers: [emailApiErrorResponse] });

function scheduleEmailActionWorkerKick() {
  after(async () => {
    try {
      await processEmailActionJobs(10);
    } catch (error) {
      console.error("[email-action-jobs] worker kick failed", {
        errorName: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  });
}
