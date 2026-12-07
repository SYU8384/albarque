import type { EmailDraftSignature, EmailDraftingFontFamily, EmailDraftingLanguageOverride, EmailDraftingPreferences, EmailDraftingTone } from "@/lib/types";
import { greetingTemplateFor, normalizeEmailLanguage } from "@/lib/email-language";

export const EMAIL_DRAFTING_TONES: EmailDraftingTone[] = ["professional", "warm", "formal", "casual"];

export const EMAIL_DRAFTING_FONT_FAMILIES: EmailDraftingFontFamily[] = [
  "system",
  "arial",
  "georgia",
  "times_new_roman",
  "verdana"
];

export const DEFAULT_EMAIL_DRAFTING_PREFERENCES: EmailDraftingPreferences = {
  closingPhrase: "Best",
  signatureName: "",
  tone: "professional",
  fontFamily: "system",
  fontSizePx: 14,
  languageOverrides: {}
};

const MAX_LANGUAGE_OVERRIDES = 12;

function normalizeLanguageOverrides(value: unknown): Record<string, EmailDraftingLanguageOverride> {
  if (!value || typeof value !== "object") return {};
  const overrides: Record<string, EmailDraftingLanguageOverride> = {};
  for (const [rawLanguage, rawOverride] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(overrides).length >= MAX_LANGUAGE_OVERRIDES) break;
    const language = normalizeEmailLanguage(rawLanguage);
    if (!language || !rawOverride || typeof rawOverride !== "object") continue;
    const override = rawOverride as Record<string, unknown>;
    const greetingTemplate = typeof override.greetingTemplate === "string" ? override.greetingTemplate.trim().slice(0, 120) : "";
    const entry: EmailDraftingLanguageOverride = {};
    if (typeof override.closingPhrase === "string" && override.closingPhrase.trim()) entry.closingPhrase = override.closingPhrase.trim().slice(0, 80);
    if (typeof override.signatureName === "string" && override.signatureName.trim()) entry.signatureName = override.signatureName.trim().slice(0, 80);
    if (typeof override.greeting === "string" && override.greeting.trim()) entry.greeting = override.greeting.trim().slice(0, 120);
    if (greetingTemplate.includes("{name}")) entry.greetingTemplate = greetingTemplate;
    if (Object.keys(entry).length > 0) overrides[language] = entry;
  }
  return overrides;
}

function signatureForLanguage(
  preferences: EmailDraftingPreferences,
  language?: string | null
): EmailDraftSignature {
  const override = language ? preferences.languageOverrides?.[normalizeEmailLanguage(language)] : undefined;
  return {
    closingPhrase: override?.closingPhrase ?? preferences.closingPhrase,
    signatureName: override?.signatureName ?? preferences.signatureName
  };
}

export function greetingTemplateForLanguage(
  preferences: EmailDraftingPreferences,
  language?: string | null
): string {
  const overrides: Record<string, string> = {};
  for (const [lang, override] of Object.entries(preferences.languageOverrides ?? {})) {
    if (override.greetingTemplate) overrides[lang] = override.greetingTemplate;
  }
  return greetingTemplateFor(language ?? "en", overrides);
}

const assistantSignatureNames = new Set(["mina", "nova", "ari", "sora", "manager", "albarque"]);

const commonClosingPattern = /^(best|best regards|regards|kind regards|warm regards|thanks|thank you|sincerely|cheers|best wishes),?$/i;

const fontFamilyCss: Record<EmailDraftingFontFamily, string> = {
  system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  arial: "Arial, Helvetica, sans-serif",
  georgia: "Georgia, serif",
  times_new_roman: "'Times New Roman', Times, serif",
  verdana: "Verdana, Geneva, sans-serif"
};

export function normalizeEmailDraftingPreferences(
  value?: Partial<EmailDraftingPreferences> | null,
  fallback?: Partial<EmailDraftingPreferences>
): EmailDraftingPreferences {
  const rawTone = typeof value?.tone === "string" ? value.tone : fallback?.tone;
  const rawFontFamily = typeof value?.fontFamily === "string" ? value.fontFamily : fallback?.fontFamily;
  const rawFontSize = Number(value?.fontSizePx ?? fallback?.fontSizePx ?? DEFAULT_EMAIL_DRAFTING_PREFERENCES.fontSizePx);

  return {
    closingPhrase: normalizeShortText(value?.closingPhrase ?? fallback?.closingPhrase, DEFAULT_EMAIL_DRAFTING_PREFERENCES.closingPhrase),
    signatureName: normalizeShortText(value?.signatureName ?? fallback?.signatureName, DEFAULT_EMAIL_DRAFTING_PREFERENCES.signatureName),
    tone: EMAIL_DRAFTING_TONES.includes(rawTone as EmailDraftingTone)
      ? (rawTone as EmailDraftingTone)
      : DEFAULT_EMAIL_DRAFTING_PREFERENCES.tone,
    fontFamily: EMAIL_DRAFTING_FONT_FAMILIES.includes(rawFontFamily as EmailDraftingFontFamily)
      ? (rawFontFamily as EmailDraftingFontFamily)
      : DEFAULT_EMAIL_DRAFTING_PREFERENCES.fontFamily,
    fontSizePx: clampInteger(rawFontSize, 12, 18, DEFAULT_EMAIL_DRAFTING_PREFERENCES.fontSizePx),
    languageOverrides: normalizeLanguageOverrides(value?.languageOverrides ?? fallback?.languageOverrides),
    ...(Object.keys(normalizeSenderOverrides(value?.senderOverrides ?? fallback?.senderOverrides)).length ? { senderOverrides: normalizeSenderOverrides(value?.senderOverrides ?? fallback?.senderOverrides) } : {})
  };
}

export function normalizeDraftReplySignature(
  suggestedReply: string,
  preferences: EmailDraftingPreferences,
  agentName?: string | null,
  language?: string | null
) {
  const trimmed = sanitizeDraftReplyBody(suggestedReply);
  const stripped = stripAssistantSignature(trimmed, agentName);
  const languageSignature = signatureForLanguage(preferences, language);
  const signature = [languageSignature.closingPhrase.trim(), languageSignature.signatureName.trim()].filter(Boolean).join("\n");

  if (!signature) return stripped;
  if (endsWithSignature(stripped, signature)) return stripped;
  // Already signed with the signature name alone (common in ja/zh business style).
  const signatureName = languageSignature.signatureName.trim();
  if (signatureName) {
    const lastLine = stripped.split(/\r?\n/u).filter((line) => line.trim()).pop()?.trim() ?? "";
    if (lastLine.toLowerCase() === signatureName.toLowerCase()) return stripped;
  }
  if (hasClosingBlock(stripped)) return stripped;
  return `${stripped.replace(/\s+$/u, "")}\n\n${signature}`;
}

export function normalizeEmailDraftSignature(value?: Partial<EmailDraftSignature> | null): EmailDraftSignature {
  return {
    closingPhrase: typeof value?.closingPhrase === "string" ? value.closingPhrase.trim().slice(0, 80) : "",
    signatureName: typeof value?.signatureName === "string" ? value.signatureName.trim().slice(0, 80) : ""
  };
}

export function appendEmailDraftSignature(body: string, signature?: Partial<EmailDraftSignature> | null) {
  const text = sanitizeDraftReplyBody(body);
  const normalizedSignature = normalizeEmailDraftSignature(signature);
  const suffix = [normalizedSignature.closingPhrase, normalizedSignature.signatureName].filter(Boolean).join("\n");
  if (!suffix || endsWithSignature(text, suffix)) return text;
  return text ? `${text.replace(/\s+$/u, "")}\n\n${suffix}` : suffix;
}

export function sanitizeDraftReplyBody(value: string) {
  const lines = value.replace(/\r\n/gu, "\n").split("\n");
  while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();

  let headerLineSeen = false;
  while (lines.length > 0) {
    const line = lines[0]?.trim() ?? "";
    if (!line) {
      if (headerLineSeen) {
        lines.shift();
        break;
      }
      lines.shift();
      continue;
    }
    if (!isReplyHeaderLine(line)) break;
    headerLineSeen = true;
    lines.shift();
  }

  return lines.join("\n").trim();
}

export function renderEmailReplyHtml(text: string, preferences: EmailDraftingPreferences, formattedPrefix = "") {
  const normalized = normalizeEmailDraftingPreferences(preferences);
  const style = [
    `font-family:${fontFamilyCss[normalized.fontFamily]}`,
    `font-size:${normalized.fontSizePx}px`,
    "line-height:1.5",
    "color:#111827",
    "white-space:normal"
  ].join(";");

  const blocks = text
    .trim()
    .split(/\n{2,}/u)
    .map((block) => block.split(/\n/u).map(escapeHtml).join("<br>"))
    .filter(Boolean);

  return `<div style="${style}">${formattedPrefix}${blocks.map((block) => `<p style="margin:0 0 12px 0;">${block}</p>`).join("")}</div>`;
}

export function emailDraftingToneLabel(tone: EmailDraftingTone) {
  switch (tone) {
    case "warm":
      return "Warm";
    case "formal":
      return "Formal";
    case "casual":
      return "Casual";
    case "professional":
    default:
      return "Professional";
  }
}

export function emailDraftingFontLabel(fontFamily: EmailDraftingFontFamily) {
  switch (fontFamily) {
    case "arial":
      return "Arial";
    case "georgia":
      return "Georgia";
    case "times_new_roman":
      return "Times New Roman";
    case "verdana":
      return "Verdana";
    case "system":
    default:
      return "System";
  }
}

function stripAssistantSignature(text: string, agentName?: string | null) {
  const lines = text.split(/\r?\n/u);
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();

  const names = new Set(assistantSignatureNames);
  if (agentName?.trim()) names.add(agentName.trim().toLowerCase());

  const lastLine = lines[lines.length - 1]?.trim().replace(/^[-\u2013\u2014]\s*/u, "");
  if (!lastLine || !names.has(lastLine.toLowerCase())) return text;

  lines.pop();
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();

  const closingLine = lines[lines.length - 1]?.trim().replace(/,$/u, "");
  if (closingLine && commonClosingPattern.test(closingLine)) {
    lines.pop();
  }

  return lines.join("\n").trim();
}

function endsWithSignature(text: string, signature: string) {
  const normalizedText = text.trim().replace(/\r\n/gu, "\n").toLowerCase();
  const normalizedSignature = signature.trim().replace(/\r\n/gu, "\n").toLowerCase();
  return normalizedText.endsWith(normalizedSignature);
}

function hasClosingBlock(text: string) {
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return false;
  const last = lines[lines.length - 1]?.replace(/^[-\u2013\u2014]\s*/u, "").replace(/,$/u, "") ?? "";
  const previous = lines[lines.length - 2]?.replace(/^[-\u2013\u2014]\s*/u, "").replace(/,$/u, "") ?? "";
  return commonClosingPattern.test(last) || commonClosingPattern.test(previous);
}

function isReplyHeaderLine(line: string) {
  return /^(subject|re|to|from|cc|bcc|date|sent|reply-to|in-reply-to|references)\s*:/iu.test(line);
}

function normalizeShortText(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, 80);
}

function clampInteger(value: number, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/gu, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}


function normalizeSenderOverrides(value: unknown): NonNullable<EmailDraftingPreferences["senderOverrides"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: NonNullable<EmailDraftingPreferences["senderOverrides"]> = {};
  for (const [address, profiles] of Object.entries(value).slice(0, 100)) {
    const email = address.trim().toLowerCase();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email)) continue;
    const normalized = normalizeLanguageOverrides(profiles);
    if (Object.keys(normalized).length) result[email] = normalized;
  }
  return result;
}

export function resolveReplyStyle(preferences: EmailDraftingPreferences, language: string, sender = "") {
  const lang = normalizeEmailLanguage(language).split("-")[0] || "en";
  const address = (sender.match(/<([^>]+)>/)?.[1] ?? sender).trim().toLowerCase();
  const profile = preferences.languageOverrides?.[normalizeEmailLanguage(language)] ?? preferences.languageOverrides?.[lang];
  const override = preferences.senderOverrides?.[address]?.[normalizeEmailLanguage(language)] ?? preferences.senderOverrides?.[address]?.[lang];
  return {
    language: lang,
    closingPhrase: override?.closingPhrase ?? profile?.closingPhrase ?? ({ja: "よろしくお願いいたします。", zh: "此致"} as Record<string, string>)[lang] ?? preferences.closingPhrase,
    signatureName: override?.signatureName ?? profile?.signatureName ?? preferences.signatureName,
    greetingTemplate: override?.greetingTemplate ?? profile?.greetingTemplate ?? greetingTemplateFor(lang),
    greeting: override?.greeting,
    fixedClosing: Boolean(override?.closingPhrase),
    tone: preferences.tone,
  };
}
