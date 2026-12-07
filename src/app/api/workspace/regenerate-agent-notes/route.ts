import { isAppLocale, type AppLocale } from "@/lib/preferences";
import { NextRequest, NextResponse } from "next/server";
import { fallbackBootstrapMutations } from "@/lib/agent-policy";
import { applyWorkspaceMutationsDirectly } from "@/lib/server/workspace-mutation-store";
import { createSupabaseAdmin } from "@/lib/server/supabase-admin";
import { getWorkspaceForUser } from "@/lib/server/workspace-store";
import { buildRegenerationBackupPath, createBackupNote, listCanonicalNotesForUser } from "@/lib/server/regenerate-agent-notes";
import { resolveBootstrapLocale } from "@/lib/server/locale-resolution";
import { withRouteAuth } from "@/lib/server/route-envelope";

export const runtime = "nodejs";

export const POST = withRouteAuth(async (user, request: NextRequest) => {
  const db = createSupabaseAdmin();
  const workspace = await getWorkspaceForUser(user.id);
  const acceptLanguage = request.headers.get("accept-language");

  let payload: { locale?: AppLocale } = {};
  try {
    payload = (await request.json()) as { locale?: AppLocale };
  } catch {
    payload = {};
  }

  const targetLocale = resolveBootstrapLocale(workspace, acceptLanguage, isAppLocale(payload.locale) ? payload.locale : undefined);

  if (targetLocale === "en") {
    return NextResponse.json({
      error: "Regenerate is only meaningful when the target locale is non-English. Switch the workspace locale to Chinese or Japanese first."
    }, { status: 400 });
  }

  const existingNotes = await listCanonicalNotesForUser(user.id, db);
  const sourceLocale: "en" | "zh-CN" = "en";
  const backupPath = buildRegenerationBackupPath();
  const backupTimestamp = new Date().toISOString();

  for (const note of existingNotes) {
    await createBackupNote({
      userId: user.id,
      title: note.title,
      originalBody: note.bodyMd,
      originalFolder: note.folderPath,
      backupPath,
      backupTimestamp,
      sourceLocale,
      targetLocale,
      db
    });
  }

  const mutations = fallbackBootstrapMutations(workspace, targetLocale);

  const applied = await applyWorkspaceMutationsDirectly(user.id, mutations, db, {
    audit: {
      sourceType: "manual",
      sourceId: "regenerate-agent-notes",
      commandText: `Regenerate canonical notes in ${targetLocale}; backed up to ${backupPath}`
    }
  });

  return NextResponse.json({
    locale: targetLocale,
    backupPath,
    backupTimestamp,
    regeneratedTitles: mutations.map((mutation) => mutation.kind === "create_note" ? mutation.title : "").filter(Boolean),
    backedUpTitles: existingNotes.map((note) => note.title),
    undoToken: applied.undoToken
  });
});