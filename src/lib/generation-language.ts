import { appLocaleNames, isAppLocale } from "./preferences";

/** Generation-only policy: reading saved content never translates it. */
export function generationLanguageInstruction(locale: unknown) {
  const language = isAppLocale(locale) ? appLocaleNames[locale] : appLocaleNames.en;
  return `Write newly generated user-facing messages, summaries, titles, reasons, and suggested actions in ${language}, the selected Albarque language. An explicit request or workflow setting for another output language overrides this default. Source text and previously saved content do not set the output language. Preserve names, exact evidence quotations, JSON keys, IDs, and enum values. Email draft bodies use their separately requested or resolved correspondence language; their summaries and explanations use the selected Albarque language. Do not retranslate saved messages or summaries.`;
}
