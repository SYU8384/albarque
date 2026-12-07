import { NextResponse } from "next/server";
import { parseRecurringTaskDefinition } from "@/lib/recurring-tasks";
import { listRecurringTasks, recurringTasksEnabled } from "@/lib/server/recurring-tasks";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { getAiCapabilities } from "@/lib/server/ai-capabilities";

export const runtime = "nodejs";

export const GET = withRouteAuth(async user => {
  const enabled = recurringTasksEnabled();
  return NextResponse.json({ enabled, tasks: enabled ? await listRecurringTasks(user.id) : [] });
}, { bearer: true });

export const POST = withRouteAuth(async (user, request) => {
  if (!recurringTasksEnabled()) {
    return NextResponse.json({ error: "unavailable" }, { status: 404 });
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const action = input.action;
  if (action !== "create" && action !== "edit" && action !== "pause" &&
      action !== "resume" && action !== "run" && action !== "delete") {
    return NextResponse.json({ error: "invalid_action" }, { status: 400 });
  }
  if (action !== "pause" && action !== "delete" && !(await getAiCapabilities(user.id)).available) {
    return NextResponse.json({ error: "assistance_unavailable" }, { status: 403 });
  }
  const definition = action === "create" || action === "edit" ? parseRecurringTaskDefinition(input) : undefined;
  if ((action === "create" || action === "edit") && !definition) {
    return NextResponse.json({ error: "invalid_definition" }, { status: 400 });
  }
  if (action !== "create" && (typeof input.id !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.id) ||
      typeof input.revision !== "number" || !Number.isInteger(input.revision) || input.revision < 1)) {
    return NextResponse.json({ error: "invalid_task" }, { status: 400 });
  }
  const { data, error } = await createSupabaseAdmin().rpc("om_manage_recurring_task", {
    p_user: user.id, p_action: action, p_id: action === "create" ? null : input.id,
    p_revision: action === "create" ? null : input.revision, p_definition: definition ?? null,
  });
  if (error) throw new Error("RECURRING_TASK_WRITE_FAILED");
  if (data !== "ok") {
    return NextResponse.json({ error: data }, { status: data === "missing" ? 404 : 409 });
  }
  return NextResponse.json({ tasks: await listRecurringTasks(user.id) });
}, { bearer: true });
