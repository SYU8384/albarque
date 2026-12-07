import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PreferencesProvider, usePreferences } from "./usePreferences";
import { DENSITY_STORAGE_KEY, THEME_STORAGE_KEY } from "../preferences";
import ThemeInitScript from "../theme-init-script";

function Appearance() {
  const { theme, resolved, setTheme } = usePreferences();
  return <><output>{theme}:{resolved}</output><button onClick={() => setTheme("light")}>Light</button></>;
}
function mount() { return render(<PreferencesProvider><Appearance /></PreferencesProvider>); }
function firstPaint() {
  const script = ThemeInitScript().props.dangerouslySetInnerHTML.__html;
  window.eval(script);
  return document.documentElement.dataset.theme;
}
function firstPaintDensity() {
  const script = ThemeInitScript().props.dangerouslySetInnerHTML.__html;
  window.eval(script);
  return document.documentElement.dataset.density;
}
beforeEach(() => {
  localStorage.clear();
  document.cookie = "om_theme=; Path=/; Max-Age=0";
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("appearance across full-page email OAuth returns", () => {
  it("preserves a selected light theme when local storage writes fail", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); });
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(screen.getByText("light:light")).toBeInTheDocument();
    view.unmount();
    expect(firstPaint()).toBe("light");
    mount();
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });

  it("does not restore a stale dark value after a failed light-mode write", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    mount();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); });
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    cleanup();
    expect(firstPaint()).toBe("light");
    mount();
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });

  it("does not overwrite the first-paint choice with uninitialized React defaults", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    firstPaint();
    const write = vi.spyOn(document.documentElement, "setAttribute");
    mount();
    expect(write.mock.calls.filter(([name]) => name === "data-theme").map(([, value]) => value)).toEqual(["dark"]);
  });

  it("still saves to local storage if cookies are disabled", () => {
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {});
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    view.unmount();
    expect(firstPaint()).toBe("light");
    mount();
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });

  it.each(["light", "dark", "system"])("restores %s if local storage disappears during navigation", theme => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    const view = mount();
    view.unmount();
    localStorage.clear();
    expect(firstPaint()).toBe(theme === "system" ? "dark" : theme);
    mount();
    expect(screen.getByText(`${theme}:${theme === "system" ? "dark" : theme}`)).toBeInTheDocument();
  });

  it("uses the cookie if reading local storage is denied", () => {
    document.cookie = "om_theme=light; Path=/";
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
    expect(firstPaint()).toBe("light");
    expect(() => mount()).not.toThrow();
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });

  it.each([
    ["compact", "compact"],
    ["comfortable", "comfortable"],
    ["invalid", "comfortable"],
    [null, "comfortable"],
  ])("restores %s density before paint as %s", (saved, expected) => {
    if (saved) localStorage.setItem(DENSITY_STORAGE_KEY, saved);
    expect(firstPaintDensity()).toBe(expected);
  });

  it("honors a valid local choice over a stale backup", () => {
    document.cookie = "om_theme=dark; Path=/";
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    expect(firstPaint()).toBe("light");
    mount();
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });

  it("ignores invalid saved values and follows OS changes only in system mode", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "invalid");
    document.cookie = "om_theme=invalid; Path=/";
    let onChange: ((event: { matches: boolean }) => void) | undefined;
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: (_: string, cb: typeof onChange) => { onChange = cb; }, removeEventListener: vi.fn() })));
    expect(firstPaint()).toBe("dark");
    mount();
    expect(screen.getByText("system:dark")).toBeInTheDocument();
    act(() => onChange?.({ matches: false }));
    expect(screen.getByText("system:light")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    act(() => onChange?.({ matches: true }));
    expect(screen.getByText("light:light")).toBeInTheDocument();
  });
});
