import { createHash } from "node:crypto";
import { briefingSettingsSignature, type EmailBriefingSettings, type EmailBriefingSelection } from "@/lib/manager-routines";
import type { EmailLabelSummary } from "@/lib/types";
import { createSupabaseAdmin } from "./supabase-admin";

export class BriefingScopeError extends Error {}
export const briefingScopeErrorResponse = (error: unknown) => error instanceof BriefingScopeError
  ? { status: 409, body: { error: error.message, code: "briefing_scope_confirmation_required" } } : undefined;

export function interpretBriefingSelection(instructions: string, settings: EmailBriefingSettings, labels: Pick<EmailLabelSummary, "id" | "name" | "status">[]): EmailBriefingSelection {
  const instructionText = instructions.trim();
  if (!instructionText || instructionText.length > 1000) throw new BriefingScopeError("Enter briefing instructions (up to 1000 characters).");
  const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
  const text = normalize(instructionText);
  // Only explicit category references determine membership. Incidental names in
  // summary-style instructions must not silently narrow the query.
  const requested = [...instructionText.matchAll(/(?:from|in|within|for)\s+(?:the\s+|my\s+)?["“]?(.+?)["”]?\s+(?:category|label)\b/gi)].map(match => match[1]);
  const zh = instructionText.match(/(?:来自|从|属于)\s*[「“"]?(.+?)[」”"]?\s*(?:分类|类别|标签)/u);
  if (zh) requested.push(zh[1]);
  const named = labels.filter(label => text.includes(normalize(label.name)) && /category|label|分类|类别|标签/i.test(instructionText));
  const names = requested.length ? requested : named.map(label => label.name);
  const references = instructionText.match(/\b(?:category|label)\b|分类|类别|标签/giu) ?? [];
  if (references.length > names.length) throw new BriefingScopeError("Clarify every requested category before confirming briefing scope.");
  if (!names.length && /category|label|分类|类别|标签/i.test(instructionText)) throw new BriefingScopeError("Specify the category name to confirm briefing scope.");
  // Unsupported selection clauses must be clarified, never interpreted as all mail.
  if (!names.length && /\b(?:from|sent by)\s+(?!the last briefing|last briefing|email\b|mail\b)\S+|\bonly\b|仅|只看/i.test(instructionText)) throw new BriefingScopeError("Please specify a category for the requested email restriction.");
  const categories = names.map(name => {
    const matches = labels.filter(label => label.status === "active" && normalize(label.name) === normalize(name.replace(/["“”]/g, "")));
    if (matches.length !== 1) throw new BriefingScopeError(`Confirm briefing scope: category “${name}” is missing or ambiguous.`);
    return matches[0];
  }).filter((label, index, all) => all.findIndex(other => other.id === label.id) === index);
  const settingsSignature = briefingSettingsSignature(settings);
  return { instructionText, settingsSignature, instructionVersion: createHash("sha256").update(JSON.stringify([instructionText, settingsSignature, categories.map(category => category.id)])).digest("hex"), categoryIds: categories.map(category => category.id), categoryNames: categories.map(category => category.name), confirmed: false };
}

export async function interpretBriefingForUser(userId: string, instructions: string, settings: EmailBriefingSettings) {
  const { data, error } = await createSupabaseAdmin().from("email_labels").select("id,name,status").eq("user_id", userId);
  if (error) throw new Error(error.message);
  return interpretBriefingSelection(instructions, settings, data ?? []);
}

export async function validateBriefingSelection(userId: string, instructions: string, settings: EmailBriefingSettings) {
  const current = settings.selection;
  if (!current?.confirmed || current.instructionText !== instructions.trim() || current.settingsSignature !== briefingSettingsSignature(settings)) throw new BriefingScopeError("Confirm briefing scope before saving or running this routine.");
  const expected = await interpretBriefingForUser(userId, instructions, settings);
  if (current.instructionVersion !== expected.instructionVersion || JSON.stringify(current.categoryIds) !== JSON.stringify(expected.categoryIds)) throw new BriefingScopeError("Confirm briefing scope again; the instructions or categories changed.");
  return { ...expected, confirmed: true };
}
