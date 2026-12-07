import { describe, expect, it } from "vitest";
import { parseChatEmail, serializeChatEmail } from "./chat-email-editor";
describe("chat email editing", () => {
 it("separates only leading headers and preserves the complete body and signature", () => {
  const body="先生\n\nSubject: this is a body line\n\nよろしくお願いいたします。\n\n署名\n大学院";
  const fields=parseChatEmail("件名：確認\n\nTo: professor@example.com\nCc: office@example.com\nBcc: private@example.com\n\n"+body);
  expect(fields).toEqual({subject:"確認",to:"professor@example.com",cc:"office@example.com",bcc:"private@example.com",body});
  expect(parseChatEmail(serializeChatEmail(fields))).toEqual(fields);
 });
 it("does not infer a recipient or subject for an unaddressed draft", () => {
  expect(parseChatEmail("石田先生\n\n本文\n\n署名")).toEqual({subject:"",to:"",cc:"",bcc:"",body:"石田先生\n\n本文\n\n署名"});
 });
});