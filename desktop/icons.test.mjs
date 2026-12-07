// @ts-check
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trayIconPath, windowIconPath } from "./icons.mjs";

describe("desktop icons", () => {
  it("uses the .ico for the Windows window and a PNG elsewhere", () => {
    expect(windowIconPath("win32")).toMatch(/albarque\.ico$/);
    expect(windowIconPath("linux")).toMatch(/albarque-256\.png$/);
    expect(windowIconPath("darwin")).toMatch(/albarque-256\.png$/);
  });

  it("picks a tray size per platform", () => {
    expect(trayIconPath("win32")).toMatch(/albarque-16\.png$/);
    expect(trayIconPath("darwin")).toMatch(/albarque-32\.png$/);
  });

  it("ships every icon file it points to", () => {
    for (const platform of /** @type {const} */ (["win32", "linux", "darwin"])) {
      expect(existsSync(windowIconPath(platform))).toBe(true);
      expect(existsSync(trayIconPath(platform))).toBe(true);
    }
  });
});
