import React from "react";
import { NextIntlClientProvider } from "next-intl";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import jaMessages from "@/messages/ja.json";
import { LandingLanguageSwitcher } from "./landing-language-switcher";

const setLocalePreference = vi.fn();

vi.mock("@/lib/hooks/usePreferences", () => ({
  usePreferences: () => ({ setLocalePreference })
}));

function renderSwitcher(locale: string, messages: Record<string, unknown>) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <LandingLanguageSwitcher />
    </NextIntlClientProvider>
  );
}

describe("LandingLanguageSwitcher", () => {
  beforeEach(() => {
    setLocalePreference.mockReset();
  });

  it("names each language in its own script and selects the current locale", () => {
    renderSwitcher("ja", jaMessages);

    const select = screen.getByRole("combobox", { name: "言語" });
    expect(select).toHaveValue("ja");
    expect(screen.getAllByRole("option").map(option => [option.getAttribute("value"), option.textContent, option.getAttribute("lang")]))
      .toEqual([["en", "English", "en"], ["ja", "日本語", "ja"], ["zh-CN", "简体中文", "zh-CN"]]);
  });

  it("stores the chosen language through the shared locale preference", () => {
    renderSwitcher("en", enMessages);

    fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: "zh-CN" } });

    expect(setLocalePreference).toHaveBeenCalledTimes(1);
    expect(setLocalePreference).toHaveBeenCalledWith("zh-CN");
  });

  it("does not reload when the current language is chosen again", () => {
    renderSwitcher("en", enMessages);

    fireEvent.change(screen.getByRole("combobox", { name: "Language" }), { target: { value: "en" } });

    expect(setLocalePreference).not.toHaveBeenCalled();
  });
});
