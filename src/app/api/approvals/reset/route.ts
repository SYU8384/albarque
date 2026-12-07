import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { approvalError } from "@/lib/server/approval-inbox-store";
import { withRouteAuth } from "@/lib/server/route-envelope";
export const runtime = "nodejs";
export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const input = await request.json();
  if (
    !input ||
    !["snapshot", "resume"].includes(input.action) ||
    (input.action === "resume" && !/^[0-9a-f-]{36}$/i.test(input.runId ?? ""))
  )
    return NextResponse.json(
      { error: "Invalid reset request." },
      { status: 400 },
    );
  const { data, error } = await createSupabaseAdmin().rpc(
    input.action === "snapshot"
      ? "om_approval_reset_snapshot"
      : "om_approval_reset_resume",
    {
      p_user_id: user.id,
      ...(input.action === "resume"
        ? { p_run_id: input.runId, p_limit: 50 }
        : {}),
    },
  );
  if (error) throw new Error(error.message);
  return NextResponse.json(
    input.action === "snapshot" ? { runId: data } : data,
  );
}, { bearer: true, mappers: [approvalError] });
