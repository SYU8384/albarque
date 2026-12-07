import { describe, expect, it } from "vitest";
import { formatInboxSender } from "./inbox-format";

describe("formatInboxSender", () => {
  it.each([
    ["Daichi Morita <daichi@example.com>", "daichi@example.com", "Daichi Morita (daichi@example.com)"],
    ['"Morita, Daichi" <daichi@example.com>', "daichi@example.com", "Morita, Daichi (daichi@example.com)"],
    ["森田 大地 <daichi@example.com>", "daichi@example.com", "森田 大地 (daichi@example.com)"],
    ["Daichi Morita", "daichi@example.com", "Daichi Morita (daichi@example.com)"],
    ["daichi@example.com", "daichi@example.com", "daichi@example.com"],
    ["DAICHI@example.com", "daichi@example.com", "daichi@example.com"],
    ["<daichi@example.com>", "daichi@example.com", "daichi@example.com"],
    ['"daichi@example.com"', "daichi@example.com", "daichi@example.com"],
    ["  ", "daichi@example.com", "daichi@example.com"],
    ["", "daichi@example.com", "daichi@example.com"],
  ])("formats %s", (sender, fromEmail, expected) => {
    expect(formatInboxSender({ sender, fromEmail })).toBe(expected);
  });
});
