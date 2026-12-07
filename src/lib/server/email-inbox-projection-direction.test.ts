import { expect, it } from "vitest";
import { mapEmailMessageRow } from "./email-inbox-projection";
import type { EmailMessageRow } from "./email-service-types";

const row = (direction?: "incoming" | "outgoing") => ({
  id: "message-1",
  user_id: "owner",
  sender: "\"Wen Lin\" <owner@example.com>",
  recipients: ["professor@example.com"],
  subject: "Re: 文献的确认",
  text_body: "Thank you for the comments.",
  received_at: "2026-11-22T03:29:51.000Z",
  ...(direction ? { direction } : {}),
}) as unknown as EmailMessageRow;

it("tells the client when a stored message is the owner's own sent mail", () => {
  expect(mapEmailMessageRow(row("outgoing"), []).direction).toBe("outgoing");
});

it("leaves received mail without a sent marker", () => {
  expect(mapEmailMessageRow(row("incoming"), []).direction).toBeUndefined();
  expect(mapEmailMessageRow(row(), []).direction).toBeUndefined();
});
