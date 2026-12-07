import { NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { listCanonicalBackupFoldersForUser } from "@/lib/server/regenerate-agent-notes";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const GET = withRouteAuth(async (user) => {
  const backups = await listCanonicalBackupFoldersForUser(user.id, createSupabaseAdmin());
  return NextResponse.json({ backups });
});
