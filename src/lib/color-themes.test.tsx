import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import enMessages from "@/messages/en.json";
import jaMessages from "@/messages/ja.json";
import zhMessages from "@/messages/zh-CN.json";
import {
  COLOR_THEME_IDS,
  COLOR_THEME_STORAGE_KEY,
  COLOR_THEMES,
  DEFAULT_COLOR_THEME,
  getColorTheme,
  isColorThemeId,
  readColorThemePreference,
  readStoredColorTheme
} from "./color-themes";
import { PreferencesProvider, usePreferences } from "./hooks/usePreferences";
import ThemeInitScript from "./theme-init-script";

function ColorThemeProbe() {
  const { colorTheme, setColorTheme } = usePreferences();
  return (
    <>
      <output>{colorTheme}</output>
      {COLOR_THEME_IDS.map(id => <button key={id} onClick={() => setColorTheme(id)}>{id}</button>)}
    </>
  );
}

const mount = () => render(<PreferencesProvider><ColorThemeProbe /></PreferencesProvider>);

function firstPaint() {
  document.documentElement.removeAttribute("data-color-theme");
  window.eval(ThemeInitScript().props.dangerouslySetInnerHTML.__html);
  return document.documentElement.dataset.colorTheme;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("colour theme registry", () => {
  it("makes the Albarque theme the default and keeps the green theme selectable", () => {
    expect(DEFAULT_COLOR_THEME).toBe("albarque");
    expect(COLOR_THEME_IDS).toEqual(["albarque", "evergreen"]);
    expect(new Set(COLOR_THEME_IDS).size).toBe(COLOR_THEMES.length);
  });

  it("validates theme ids and falls back to the default for unknown ones", () => {
    expect(isColorThemeId("evergreen")).toBe(true);
    expect(isColorThemeId("green")).toBe(false);
    expect(isColorThemeId(undefined)).toBe(false);
    expect(readColorThemePreference(() => "evergreen", COLOR_THEME_IDS, DEFAULT_COLOR_THEME)).toBe("evergreen");
    expect(readColorThemePreference(() => "neon", COLOR_THEME_IDS, DEFAULT_COLOR_THEME)).toBe("albarque");
    expect(readColorThemePreference(() => { throw new Error("denied"); }, COLOR_THEME_IDS, DEFAULT_COLOR_THEME)).toBe("albarque");
    expect(getColorTheme("evergreen").chrome.dark).toBe("#0f1417");
  });

  it("names every theme in every locale", () => {
    for (const messages of [enMessages, jaMessages, zhMessages]) {
      const names: Record<string, string> = messages.settings.appearance.colorTheme.themes;
      for (const id of COLOR_THEME_IDS) expect(names[id]).toBeTruthy();
      expect(messages.settings.appearance.colorTheme.label).toBeTruthy();
    }
  });

  it("defines light and dark tokens for every non-default theme", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    for (const id of COLOR_THEME_IDS.filter(id => id !== DEFAULT_COLOR_THEME)) {
      expect(css).toContain(`html[data-color-theme="${id}"] {`);
      expect(css).toContain(`html[data-color-theme="${id}"][data-theme="dark"] {`);
    }
  });
});

describe("colour theme selection and persistence", () => {
  it("applies the default before paint when nothing is stored", () => {
    expect(firstPaint()).toBe("albarque");
    expect(readStoredColorTheme()).toBe("albarque");
  });

  it("restores a stored choice before paint and ignores invalid values", () => {
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, "evergreen");
    expect(firstPaint()).toBe("evergreen");
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, "neon");
    expect(firstPaint()).toBe("albarque");
  });

  it("falls back to the default before paint if storage is denied", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
    expect(firstPaint()).toBe("albarque");
  });

  it("saves a new choice, applies it to <html> and restores it on the next load", () => {
    const view = mount();
    expect(screen.getByRole("status")).toHaveTextContent("albarque");
    fireEvent.click(screen.getByRole("button", { name: "evergreen" }));
    expect(screen.getByRole("status")).toHaveTextContent("evergreen");
    expect(localStorage.getItem(COLOR_THEME_STORAGE_KEY)).toBe("evergreen");
    expect(document.documentElement.dataset.colorTheme).toBe("evergreen");
    view.unmount();

    expect(firstPaint()).toBe("evergreen");
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("evergreen");
  });

  it("keeps the colour theme independent of light and dark mode", () => {
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, "evergreen");
    localStorage.setItem("albarque.prefs.v1.theme", "dark");
    firstPaint();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.colorTheme).toBe("evergreen");
  });

  it("keeps the choice for the page if saving fails", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "evergreen" }));
    expect(screen.getByRole("status")).toHaveTextContent("evergreen");
    expect(document.documentElement.dataset.colorTheme).toBe("evergreen");
  });
});
