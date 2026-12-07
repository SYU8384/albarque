import { detectEmailLanguage } from "@/lib/email-language";
import { displayEmailSegments } from "@/lib/email-conversation-segments";
import { isAppLocale, isLocalePreference, resolveLocale, type AppLocale, type LocalePreference } from "@/lib/preferences";
import { defaultUpdatesPreferences, parseUpdatesPreferences, updatesLanguageName, updatesOutputLanguage } from "@/lib/updates-policy";
import type { Workspace } from "@/lib/types";

/**
 * Resolves the bootstrap locale from explicit payload, workspace preference,
 * browser Accept-Language header, and finally "en". Shared by the agent and
 * regenerate-agent-notes routes.
 */
export function resolveBootstrapLocale(
  workspace: Pick<Workspace, "localePreference">,
  acceptLanguage: string | null | undefined,
  explicitLocale?: AppLocale
): AppLocale {
  if (explicitLocale) return explicitLocale;
  const preference: LocalePreference = isLocalePreference(workspace.localePreference)
    ? workspace.localePreference
    : "auto";
  return resolveLocale(preference, acceptLanguage ?? undefined);
}

/**
 * Resolves email output language before generation so cache keys can include it.
 */
export async function resolveContentLanguageOverride(
  db: { from(table: string): unknown },
  userId: string,
  workspace: Pick<Workspace, "localePreference">,
  source: { subject?: string | null; text?: string | null },
): Promise<{ locale?: AppLocale; outputLanguage?: string; instruction?: string } | undefined> {
  try {
    const query = db.from("manager_proactive_settings") as {
      select?: (cols: string) => {
        eq?: (col: string, val: string) => {
          maybeSingle?: () => Promise<{ data?: { locale?: string | null; connected_preferences?: unknown } | null }>;
        };
      };
    };
    const row = (await query?.select?.("locale, connected_preferences")?.eq?.("user_id", userId)?.maybeSingle?.())?.data;
    const prefs = parseUpdatesPreferences(row?.connected_preferences) ?? defaultUpdatesPreferences;
    const productLocale = resolveBootstrapLocale(workspace, row?.locale);
    const currentText = displayEmailSegments(source.text ?? "").find(s => s.id === "current")?.bodyText;
    const detected = detectEmailLanguage(
      { subject: source.subject ?? "", text: currentText ?? "" },
      productLocale,
    );
    const resolved = updatesOutputLanguage(prefs, productLocale, [detected]);
    if (isAppLocale(resolved)) {
      return { locale: resolved, outputLanguage: resolved };
    }
    return {
      outputLanguage: resolved,
      instruction: `Output language: Write newly generated user-facing summaries, titles, reasons, and suggested actions in ${updatesLanguageName(resolved)}.`,
    };
  } catch {
    return undefined;
  }
}