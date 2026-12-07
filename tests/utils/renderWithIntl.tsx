import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { render, type RenderOptions, type RenderResult } from "@testing-library/react";
import jaMessages from "../../messages/ja.json";
import enMessages from "../../messages/en.json";
import zhMessages from "../../messages/zh-CN.json";
import { PreferencesProvider } from "../../src/lib/hooks/usePreferences";

export type IntlLocale = "en" | "zh-CN" | "ja";

const MESSAGES_BY_LOCALE: Record<IntlLocale, typeof enMessages> = {
  "en": enMessages,
  "zh-CN": zhMessages,
  ja: jaMessages
};

function IntlProvider({
  children,
  locale = "en" as IntlLocale
}: {
  children: React.ReactNode;
  locale?: IntlLocale;
}) {
  return (
    <NextIntlClientProvider locale={locale} messages={MESSAGES_BY_LOCALE[locale]}>
      <PreferencesProvider>{children}</PreferencesProvider>
    </NextIntlClientProvider>
  );
}

export function renderWithIntl(
  ui: React.ReactNode,
  options: RenderOptions & { locale?: IntlLocale } = {}
): RenderResult {
  const { locale = "en", ...rest } = options;
  return render(ui, { wrapper: ({ children }) => <IntlProvider locale={locale}>{children}</IntlProvider>, ...rest });
}
