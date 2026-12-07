import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import {
  KEYBOARD_SHORTCUTS_STORAGE_KEY,
  keyboardShortcutsEnabled,
  likelyHasHardwareKeyboard,
  setKeyboardShortcutsEnabled,
  useKeyboardShortcutsEnabled,
} from "./keyboard-shortcuts-preference";

vi.mock("@/lib/hooks/usePreferences", () => ({
  usePreferences: () => ({ theme: "system", setTheme: vi.fn(), density: "comfortable", setDensity: vi.fn() }),
}));

const pointer = (fine: boolean) => (query: string) => ({ matches: query === "(any-pointer: fine)" ? fine : false });

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("keyboardShortcutsEnabled", () => {
  it("defaults on with a mouse or trackpad and off on touch-only devices", () => {
    expect(likelyHasHardwareKeyboard(pointer(true))).toBe(true);
    expect(likelyHasHardwareKeyboard(pointer(false))).toBe(false);
    expect(keyboardShortcutsEnabled(null, pointer(true))).toBe(true);
    expect(keyboardShortcutsEnabled(null, pointer(false))).toBe(false);
  });

  it("lets the stored choice win over the device default", () => {
    expect(keyboardShortcutsEnabled("off", pointer(true))).toBe(false);
    expect(keyboardShortcutsEnabled("on", pointer(false))).toBe(true);
    expect(keyboardShortcutsEnabled("garbage", pointer(false))).toBe(false);
  });
});

describe("useKeyboardShortcutsEnabled", () => {
  it("toggles per device and updates every subscriber", () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: pointer(true) });
    const first = renderHook(() => useKeyboardShortcutsEnabled());
    const second = renderHook(() => useKeyboardShortcutsEnabled());
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](false));
    expect(window.localStorage.getItem(KEYBOARD_SHORTCUTS_STORAGE_KEY)).toBe("off");
    expect(first.result.current[0]).toBe(false);
    expect(second.result.current[0]).toBe(false);
    act(() => setKeyboardShortcutsEnabled(true));
    expect(second.result.current[0]).toBe(true);
  });

  it("follows a change made in another tab", () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: pointer(true) });
    const { result } = renderHook(() => useKeyboardShortcutsEnabled());
    act(() => {
      window.localStorage.setItem(KEYBOARD_SHORTCUTS_STORAGE_KEY, "off");
      window.dispatchEvent(new StorageEvent("storage", { key: KEYBOARD_SHORTCUTS_STORAGE_KEY }));
    });
    expect(result.current[0]).toBe(false);
  });
});

describe("Appearance page", () => {
  it("switches shortcuts off and on for this device", async () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: pointer(true) });
    const { default: AppearanceSettingsPage } = await import("@/app/[locale]/(app)/settings/appearance/page");
    render(<NextIntlClientProvider locale="en" messages={en}><AppearanceSettingsPage /></NextIntlClientProvider>);
    const group = screen.getByRole("radiogroup", { name: "Keyboard shortcuts" });
    const on = screen.getByRole("radio", { name: "On" });
    const off = screen.getByRole("radio", { name: "Off" });
    expect(group).toContainElement(on);
    expect(on).toHaveAttribute("aria-checked", "true");
    fireEvent.click(off);
    expect(off).toHaveAttribute("aria-checked", "true");
    expect(window.localStorage.getItem(KEYBOARD_SHORTCUTS_STORAGE_KEY)).toBe("off");
    fireEvent.click(on);
    expect(window.localStorage.getItem(KEYBOARD_SHORTCUTS_STORAGE_KEY)).toBe("on");
  });
});
