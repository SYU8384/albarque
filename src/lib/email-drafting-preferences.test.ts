import { describe, expect, it } from "vitest";
import {
  appendEmailDraftSignature,
  normalizeDraftReplySignature,
  sanitizeDraftReplyBody
} from "./email-drafting-preferences";
import type { EmailDraftingPreferences } from "./types";

const preferences: EmailDraftingPreferences = {
  closingPhrase: "Best",
  signatureName: "Wen",
  tone: "professional",
  fontFamily: "system",
  fontSizePx: 14
};

describe("email drafting preferences", () => {
  it("appends the explicitly visible compose signature only once", () => {
    const signature = { closingPhrase: "Best", signatureName: "Wen" };
    expect(appendEmailDraftSignature("Thank you.", signature)).toBe("Thank you.\n\nBest\nWen");
    expect(appendEmailDraftSignature("Thank you.\n\nBest\nWen", signature)).toBe("Thank you.\n\nBest\nWen");
  });
  it("removes generated reply headers from the suggested body", () => {
    expect(sanitizeDraftReplyBody([
      "Subject: Re: About absence",
      "To: Professor Prescott <prescott@hollin.jp>",
      "",
      "Dear Professor Prescott,",
      "",
      "Thank you for letting me know."
    ].join("\n"))).toBe([
      "Dear Professor Prescott,",
      "",
      "Thank you for letting me know."
    ].join("\n"));
  });

  it("does not append another closing when the model already included one", () => {
    const reply = [
      "Dear Professor Prescott,",
      "",
      "Thank you for letting me know.",
      "",
      "Best,",
      "Wen"
    ].join("\n");

    expect(normalizeDraftReplySignature(reply, preferences, "Mina")).toBe(reply);
  });

  it("does not append the signature when the body already ends with the signature name", () => {
    const reply = [
      "さくらカード株式会社　ご担当者様",
      "",
      "ご案内ありがとうございます。",
      "",
      "Wen"
    ].join("\n");

    expect(normalizeDraftReplySignature(reply, preferences, "Mina")).toBe(reply);
  });
});
