import { describe, expect, it } from "vitest";
import { gmailSenderWithName } from "./gmail-sender";

describe("gmailSenderWithName", () => {
  it.each([
    ["Daichi Morita <daichi@example.com>", '\"Daichi Morita\" <daichi@example.com>'],
    ['"Morita, Daichi" <daichi@example.com>', '\"Morita, Daichi\" <daichi@example.com>'],
    ["森田 大地 <daichi@example.com>", '\"森田 大地\" <daichi@example.com>'],
    ["=?UTF-8?B?5qOu55Sw?= <daichi@example.com>", '\"森田\" <daichi@example.com>'],
    ["daichi@example.com", "daichi@example.com"],
    ["<daichi@example.com>", "daichi@example.com"],
    ["Wrong <other@example.com>", "daichi@example.com"],
    ["One <daichi@example.com>, Two <other@example.com>", "daichi@example.com"],
    ["Name <daichi@example.com>\r\nBcc: other@example.com", "daichi@example.com"],
    [undefined, "daichi@example.com"],
  ])("preserves verified header %s", (header, expected) => {
    expect(gmailSenderWithName(header, "daichi@example.com")).toBe(expected);
  });
});
