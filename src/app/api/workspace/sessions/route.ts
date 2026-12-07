import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/server/supabase-server";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

type PatchBody = {
  sessionId: string;
  patch: {
    lastRotatedAt?: string | null;
    messageCount?: number | null;
    doctorWarnings?: string[];
  };
};

export const POST = withRouteAuth(async (user, req: NextRequest) => {
  const body = (await req.json()) as PatchBody;

  if (!body?.sessionId || typeof body.sessionId !== "string") {
    return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
  }
  if (!body.patch || typeof body.patch !== "object") {
    return NextResponse.json({ error: "patch is required" }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("agent_sessions")
    .update({
      last_rotated_at: body.patch.lastRotatedAt ?? null,
      message_count: body.patch.messageCount ?? null,
      doctor_warnings: body.patch.doctorWarnings ?? [],
      updated_at: new Date().toISOString()
    })
    .eq("id", body.sessionId)
    .eq("user_id", user.id)
    .select("id")
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Session not found or not owned by user." },
      { status: 404 }
    );
  }

  return NextResponse.json({ ok: true, sessionId: data.id }, { status: 200 });
});
