import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { BADGE_SIZE, badgeDescription, badgeLabel, badgePixels, badgePng } from "./badge.mjs";

const at = (pixels, x, y) => [...pixels.subarray((y * BADGE_SIZE + x) * 4, (y * BADGE_SIZE + x) * 4 + 4)];

it("encodes a valid 16×16 PNG of the badge pixels", () => {
  const png = badgePng(3);
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(16);
  expect(png.readUInt32BE(20)).toBe(16);
  const idat = png.indexOf("IDAT");
  const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  expect(rows.length).toBe(16 * (1 + 16 * 4));
  const pixels = badgePixels(3);
  for (let y = 0; y < 16; y++) expect(rows.subarray(y * 65 + 1, (y + 1) * 65).equals(pixels.subarray(y * 64, (y + 1) * 64))).toBe(true);
});

it("keeps the badge small, in the bottom-right, inside the circle Electron clips to", () => {
  const pixels = badgePixels(5);
  let covered = 0;
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const alpha = at(pixels, x, y)[3];
      if (!alpha) continue;
      covered += alpha / 255;
      // Every visible pixel lies within Electron's 16px circular clip.
      expect(Math.hypot(x + 0.5 - 8, y + 0.5 - 8)).toBeLessThanOrEqual(8.5);
    }
  }
  // Under half the square, where the old full-size dot covered over three quarters.
  expect(covered).toBeLessThan(16 * 16 * 0.5);
  // Top-left clear; red behind the digit.
  expect(at(pixels, 2, 2)[3]).toBe(0);
  expect(at(pixels, 5, 9)).toEqual([0xd9, 0x30, 0x25, 0xff]);
});

it("writes the count in white, up to 9+", () => {
  expect(badgeLabel(1)).toBe("1");
  expect(badgeLabel(9)).toBe("9");
  expect(badgeLabel(10)).toBe("9+");
  expect(badgeLabel(4000)).toBe("9+");

  expect(badgePixels(1).equals(badgePixels(8))).toBe(false);
  expect(badgePixels(12).equals(badgePixels(99))).toBe(true);
  expect(badgeDescription(3)).toBe("3 unread");
  expect(badgeDescription(0)).toBe("");
});
