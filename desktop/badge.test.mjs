import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { badgeDescription, badgeDotPng } from "./badge.mjs";

it("draws a valid PNG dot with a clear background", () => {
  const png = badgeDotPng(16);
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(16);
  const idat = png.indexOf("IDAT");
  const pixels = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  expect(pixels.length).toBe(16 * (1 + 16 * 4));
  // Corner clear, centre red.
  expect(pixels[1 + 3]).toBe(0);
  const centre = 8 * (1 + 64) + 1 + 8 * 4;
  expect([...pixels.subarray(centre, centre + 4)]).toEqual([0xd9, 0x30, 0x25, 0xff]);
  expect(badgeDescription(3)).toBe("3 unread");
});
