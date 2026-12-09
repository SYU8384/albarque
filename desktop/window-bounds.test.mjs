import { expect, it } from "vitest";
import { fitToWorkArea, minimumSize, openingBounds } from "./window-bounds.mjs";

const laptop150 = { x: 0, y: 0, width: 1280, height: 672 }; // 1920x1080 at 150%, taskbar shown
const fullHd = { x: 0, y: 0, width: 1920, height: 1040 };
const ultrawide = { x: 1920, y: 0, width: 3440, height: 1400 };

it("opens at the usual size, but never larger than the screen", () => {
  expect(openingBounds(laptop150)).toEqual({ x: 0, y: 0, width: 1280, height: 672 });
  expect(openingBounds({ x: 0, y: 0, width: 1024, height: 600 })).toEqual({ x: 0, y: 0, width: 1024, height: 600 });
});

it("opens larger and centred on big screens, up to a comfortable size", () => {
  expect(openingBounds(fullHd)).toEqual({ x: 192, y: 78, width: 1536, height: 884 });
  expect(openingBounds(ultrawide)).toEqual({ x: 1920 + 920, y: 200, width: 1600, height: 1000 });
});

it("shrinks a window moved to a smaller screen and keeps it on that screen", () => {
  const second = { x: -1280, y: 0, width: 1280, height: 672 };
  expect(fitToWorkArea({ x: -1500, y: 40, width: 1536, height: 884 }, second)).toEqual({ x: -1280, y: 0, width: 1280, height: 672 });
  expect(fitToWorkArea({ x: 100, y: 100, width: 1400, height: 600 }, laptop150)).toEqual({ x: 0, y: 72, width: 1280, height: 600 });
});

it("leaves a window that fits where it was put, even partly off screen", () => {
  expect(fitToWorkArea({ x: 400, y: 300, width: 1200, height: 600 }, laptop150)).toBeNull();
  expect(fitToWorkArea({ x: 0, y: 0, width: 1280, height: 672 }, laptop150)).toBeNull();
});

it("lets the window go below its usual minimum only on a screen smaller than that", () => {
  expect(minimumSize(fullHd)).toEqual({ width: 720, height: 520 });
  expect(minimumSize({ x: 0, y: 0, width: 640, height: 480 })).toEqual({ width: 640, height: 480 });
});
