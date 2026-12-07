import { describe, expect, it } from "vitest";
import {
  bouncedDraftUpdate,
  complainedDraftUpdate,
  deliveryUnknownDraftUpdate,
  deliveredDraftUpdate,
  editableDraftStates,
  failedDraftUpdate,
  inboxVisibleDraftStates,
  inboundDraftState,
  rejectDraftUpdate,
  saveDraftUpdate,
  sendingDraftUpdate,
  sentDraftUpdate
} from "./email-draft-lifecycle";

describe("email draft lifecycle", () => {
  const now = "2026-06-01T00:00:00.000Z";

  it("defines the draft states visible in the Inbox", () => {
    expect(inboxVisibleDraftStates).toEqual(["draft", "failed", "bounced", "complained", "delivery_unknown"]);
    expect(editableDraftStates).toEqual(["draft", "failed", "bounced", "complained"]);
  });

  it("creates inbound drafts in draft state", () => {
    expect(inboundDraftState).toBe("draft");
  });

  it("resets edited drafts to draft and clears delivery errors", () => {
    expect(saveDraftUpdate("Thanks.", now)).toEqual({
      suggested_reply: "Thanks.",
      state: "draft",
      last_error: null,
      sent_message_id: null,
      send_method: null,
      updated_at: now
    });
  });

  it("builds user decision and send attempt transitions", () => {
    expect(rejectDraftUpdate(now)).toEqual({ state: "rejected", updated_at: now });
    expect(sendingDraftUpdate(now)).toEqual({ state: "sending", last_error: null, updated_at: now });
    expect(sentDraftUpdate("resend-1", "resend", now)).toEqual({
      state: "sent",
      sent_message_id: "resend-1",
      send_method: "resend",
      last_error: null,
      updated_at: now
    });
    expect(sentDraftUpdate("smtp-1", "smtp", now)).toEqual({
      state: "sent",
      sent_message_id: "smtp-1",
      send_method: "smtp",
      last_error: null,
      updated_at: now
    });
    expect(failedDraftUpdate(new Error("SMTP failed"), now)).toEqual({
      state: "failed",
      last_error: "SMTP failed",
      updated_at: now
    });
    expect(deliveryUnknownDraftUpdate("resend-1", "resend", new Error("Finalize failed"), now)).toEqual({
      state: "delivery_unknown",
      sent_message_id: "resend-1",
      send_method: "resend",
      last_error: "Finalize failed",
      updated_at: now
    });
  });

  it("builds webhook transitions with allowed source states", () => {
    expect(deliveredDraftUpdate(now)).toEqual({
      update: { state: "delivered", updated_at: now },
      allowedCurrentStates: ["sent", "delivery_unknown"]
    });
    expect(bouncedDraftUpdate("mailbox missing", now)).toEqual({
      update: { state: "bounced", last_error: "mailbox missing", updated_at: now },
      allowedCurrentStates: ["sent", "delivered", "delivery_unknown"]
    });
    expect(complainedDraftUpdate("spam complaint", now)).toEqual({
      update: { state: "complained", last_error: "spam complaint", updated_at: now },
      allowedCurrentStates: ["sent", "delivered", "bounced", "delivery_unknown"]
    });
  });
});
