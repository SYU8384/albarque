import type { GetReceivingEmailResponseSuccess } from "resend";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMock = vi.fn();
const normalizeReceivedEmailBodyMock = vi.fn();
const retrieveReceivedAttachmentsMock = vi.fn();

vi.mock("./resend-inbound", async (importOriginal) => ({
  ...await importOriginal<typeof import("./resend-inbound")>(),
  createResendClient: () => ({
    emails: {
      send: sendMock
    }
  }),
  normalizeReceivedEmailBody: normalizeReceivedEmailBodyMock,
  retrieveReceivedAttachments: retrieveReceivedAttachmentsMock
}));

const baseEmail = {
  id: "email_received_123",
  from: "Customer <customer@example.com>",
  to: ["support@albarque.com"],
  cc: [],
  bcc: [],
  subject: "Need help",
  text: "I need help with my workspace.",
  html: null
} as unknown as GetReceivingEmailResponseSuccess;

describe("forwardContactEmail", () => {
  beforeEach(() => {
    vi.resetModules();
    sendMock.mockReset().mockResolvedValue({ data: { id: "resend_forward_123" } });
    retrieveReceivedAttachmentsMock.mockReset().mockResolvedValue([]);
    normalizeReceivedEmailBodyMock.mockReset().mockResolvedValue({ text: "I need help with my workspace." });
  });

  it("forwards support mail to its configured recipient with the customer as Reply-To", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");

    const result = await forwardContactEmail(baseEmail, {
      ALBARQUE_EMAIL_DOMAIN: "albarque.com",
      ALBARQUE_PRIVACY_CONTACT_EMAIL: "privacy-owner@example.com",
      ALBARQUE_SUPPORT_CONTACT_EMAIL: "support-owner@example.com"
    });

    expect(result).toEqual({ forwarded: true, contact: "support", messageId: "resend_forward_123" });
    expect(sendMock).toHaveBeenCalledWith({
      from: "Albarque Support <support@albarque.com>",
      to: "support-owner@example.com",
      replyTo: "customer@example.com",
      subject: "[Albarque support] Need help",
      text: expect.stringContaining("Forwarded support contact message")
    }, {
      idempotencyKey: "albarque-contact-support-forward-email_received_123"
    });
  });

  it("preserves explicit reply addresses and sends attachments with their original bytes", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    const screenshot = {
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      filename: "screenshot.png",
      contentType: "image/png"
    };
    const inline = { ...screenshot, filename: "inline.png", contentId: "screenshot@example.com" };
    retrieveReceivedAttachmentsMock.mockResolvedValue([screenshot, inline]);
    normalizeReceivedEmailBodyMock.mockResolvedValue({
      text: "I need help with my workspace.",
      html: '<p><img src="cid:screenshot@example.com"></p>'
    });
    const email = { ...baseEmail, reply_to: ["Help Desk <desk@example.com>", "team@example.com"] };
    await forwardContactEmail(email, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@example.com" });

    expect(retrieveReceivedAttachmentsMock).toHaveBeenCalledWith(email);
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "owner@example.com",
      replyTo: ["Help Desk <desk@example.com>", "team@example.com"],
      html: expect.stringContaining('src="cid:screenshot@example.com"'),
      attachments: [screenshot, inline]
    }), expect.anything());
  });

  it("uses the original Reply-To header if Resend has no parsed reply addresses", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    await forwardContactEmail({
      ...baseEmail,
      reply_to: null,
      headers: { "rEpLy-To": '"Desk, North" <north@example.com>, ops@example.com' }
    }, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@example.com" });

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      replyTo: ["north@example.com", "ops@example.com"]
    }), expect.anything());
  });

  it("delivers a verification forward to the same Gmail destination with a separate subject prefix", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    normalizeReceivedEmailBodyMock.mockResolvedValue({
      text: "",
      html: '<p><a href="https://example.com/verify">Verify this address</a></p>'
    });
    const verification = { ...baseEmail, from: "noreply@example.com", subject: "Verify your email address" };
    await forwardContactEmail(verification, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@gmail.com" });

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      from: "Albarque Support <support@albarque.com>",
      to: "owner@gmail.com",
      replyTo: "noreply@example.com",
      subject: "[Albarque support verification] Verify your email address",
      html: expect.stringContaining('href="https://example.com/verify"'),
      text: expect.stringContaining("Verify this address")
    }), expect.anything());
  });

  it("recognizes explicit verification instructions from a provider's shared mailbox", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    normalizeReceivedEmailBodyMock.mockResolvedValue({ text: "Use this code to verify your email address: 123456." });
    await forwardContactEmail({
      ...baseEmail,
      from: "help@example.com",
      subject: "Verify your email address"
    }, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@example.com" });

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      subject: "[Albarque support verification] Verify your email address"
    }), expect.anything());
  });

  it("keeps an automated help-desk relay about a verification problem in ordinary support mail", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    normalizeReceivedEmailBodyMock.mockResolvedValue({ text: "A customer says the code has not arrived." });
    await forwardContactEmail({
      ...baseEmail,
      from: "noreply@example.com",
      subject: "Verification code not working",
      headers: { "Auto-Submitted": "auto-generated" }
    }, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@example.com" });

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      subject: "[Albarque support] Verification code not working"
    }), expect.anything());
  });

  it("fails the webhook send attempt if an attachment cannot be retrieved", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");
    retrieveReceivedAttachmentsMock.mockRejectedValue(new Error("Attachment unavailable"));
    await expect(forwardContactEmail(baseEmail, { ALBARQUE_SUPPORT_CONTACT_EMAIL: "owner@example.com" }))
      .rejects.toThrow("Attachment unavailable");
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("does not handle unrelated recipients, leaving them available for tenant routing", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");

    const result = await forwardContactEmail({ ...baseEmail, to: ["om-rte_test@albarque.com"] }, {
      ALBARQUE_EMAIL_DOMAIN: "albarque.com",
      ALBARQUE_PRIVACY_CONTACT_EMAIL: "privacy-owner@example.com",
      ALBARQUE_SUPPORT_CONTACT_EMAIL: "support-owner@example.com"
    });

    expect(result).toEqual({ forwarded: false });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("treats a message addressed to both public aliases as a privacy contact and forwards it once", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");

    const result = await forwardContactEmail({
      ...baseEmail,
      to: ["support@albarque.com", "privacy@albarque.com"]
    }, {
      ALBARQUE_EMAIL_DOMAIN: "albarque.com",
      ALBARQUE_PRIVACY_CONTACT_EMAIL: "privacy-owner@example.com",
      ALBARQUE_SUPPORT_CONTACT_EMAIL: "support-owner@example.com"
    });

    expect(result).toMatchObject({ forwarded: true, contact: "privacy" });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "privacy-owner@example.com",
      subject: "[Albarque privacy] Need help"
    }), expect.anything());
  });

  it("fails closed when support forwarding has not been configured", async () => {
    const { forwardContactEmail } = await import("./privacy-contact-forwarding");

    await expect(forwardContactEmail(baseEmail, {
      ALBARQUE_EMAIL_DOMAIN: "albarque.com",
      ALBARQUE_PRIVACY_CONTACT_EMAIL: "privacy-owner@example.com"
    })).rejects.toThrow("ALBARQUE_SUPPORT_CONTACT_EMAIL is required");
  });
});
