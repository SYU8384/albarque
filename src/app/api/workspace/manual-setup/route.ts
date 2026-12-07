import { fallbackBootstrapMutations } from "@/lib/agent-policy";
import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { getWorkspaceForUser, updateWorkspaceSettings } from "@/lib/server/workspace-store";
import { applyWorkspaceMutationAction } from "@/lib/server/workspace-mutation-store";
import { hasBaselineBootstrapNotes } from "@/lib/bootstrap-status";

export const POST = withRouteAuth(async user => {
  const workspace = await getWorkspaceForUser(user.id);
  const legacyRoot = workspace.notes.find(note => note.folderPath === "/" && /^agents([.]md)?$/i.test(note.title.trim()));
  const baseline = workspace.notes.filter(note => !note.folderPath || note.folderPath === "OpenClaw");
  if (!hasBaselineBootstrapNotes(baseline)) {
    const existing = baseline.find(note => /^agents([.]md)?$/i.test(note.title.trim())) ?? legacyRoot;
    await applyWorkspaceMutationAction(user.id, { action: "apply", mutation: existing ? {
      kind: "update_note", noteId: existing.id, patch: { noteType: "skill", ...(existing === legacyRoot ? { folderPath: "OpenClaw" } : {}) },
    } : {
      kind: "create_note", title: "AGENTS.md", folderPath: "OpenClaw", noteType: "skill",
      bodyMd: fallbackBootstrapMutations(workspace, workspace.localePreference === "ja" || workspace.localePreference === "zh-CN" ? workspace.localePreference : "en")[0]?.bodyMd ?? "# Workspace instructions\n\nHelp across Inbox, Projects, Calendar, Relationships and everyday life. AI assistance is optional. Never send email or change saved information without the user's authorization.",
    } });
  }
  await updateWorkspaceSettings(user.id, { onboardingComplete: true, ...(workspace.bootstrapAnswers ? { bootstrapAnswers: { ...workspace.bootstrapAnswers, introductionStatus: "pending" } } : {}) });
  return NextResponse.json({ workspace: await getWorkspaceForUser(user.id) });
});
