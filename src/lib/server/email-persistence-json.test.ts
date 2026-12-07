import { expect, it } from "vitest";
import { prepareEmailInsert } from "./email-persistence-json";
import { buildEmailCardPreview } from "../email-card-preview";

it("preserves the entire valid source email and valid emoji while repairing a split derived excerpt", () => {
  const body = "a".repeat(358) + "😀" + "full original body";
  const input = { text_body: body, html_body: "<p>😀</p>", card_preview: body.slice(0,359)+"…", triage_decision_evidence: { excerpts: ["good 😀", "bad \udc00"] } };
  const result = prepareEmailInsert(input);
  expect(result.payload.text_body).toBe(body);
  expect(result.payload.html_body).toBe(input.html_body);
  expect(result.repairedFields).toEqual(["card_preview", "triage_decision_evidence"]);
  expect(String(result.payload.card_preview).isWellFormed()).toBe(true);
  expect(JSON.parse(JSON.stringify(result.payload)).triage_decision_evidence.excerpts).toEqual(["good 😀", "bad �"]);
  expect(input.card_preview.isWellFormed()).toBe(false);
});
it("does not clone or alter already-valid nested JSON and retains nullable fields", () => {
  const evidence = { text: "Japanese 日本語, 😀 and musical 𝄞 text", flags: ["safe"] };
  const result = prepareEmailInsert({ text_body: "unchanged", triage_decision_evidence: evidence, in_reply_to: null, optional: undefined });
  expect(result.repairedFields).toEqual([]);
  expect(result.payload.triage_decision_evidence).toBe(evidence);
  expect(result.payload.in_reply_to).toBeNull();
  expect(result.payload).toHaveProperty("optional", undefined);
});
it("handles malformed source text without dropping the message or changing valid characters", () => {
  expect(prepareEmailInsert({ subject: "left \ud83d right", recipients: ["fixture@example.com"] })).toEqual({ payload: { subject: "left � right", recipients: ["fixture@example.com"] }, repairedFields: ["subject"] });
});
it("keeps the preview boundary fix and insert guard compatible", () => {
  const card = buildEmailCardPreview({ textBody: "a".repeat(358)+"😀tail" });
  expect(card.unicodeBoundaryAdjusted).toBe(true);
  expect(prepareEmailInsert({card_preview:card.preview}).repairedFields).toEqual([]);
});
