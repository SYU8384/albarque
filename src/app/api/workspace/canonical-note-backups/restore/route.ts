import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { restoreCanonicalBackupFolder } from "@/lib/server/regenerate-agent-notes";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const payload = (await request.json().catch(() => ({}))) as { backupPath?: string };
  if (typeof payload?.backupPath !== "string" || !payload.backupPath) {
    return NextResponse.json({ error: "backupPath is required." }, { status: 400 });
  }
  const result = await restoreCanonicalBackupFolder(user.id, payload.backupPath, createSupabaseAdmin());
  return NextResponse.json({ ok: true, ...result });
});
