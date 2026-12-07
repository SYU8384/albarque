import { beforeEach, describe, expect, it, vi } from "vitest";

const { createTransportMock, sendMailMock } = vi.hoisted(() => ({
  createTransportMock: vi.fn(),
  sendMailMock: vi.fn()
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: createTransportMock
  }
}));

import { clearSmtpTransportPoolForTests, defaultsForProvider, normalizeSmtpInput, sendThreadedReply } from "./smtp-relay";

describe("SMTP relay configuration", () => {
  beforeEach(() => {
    clearSmtpTransportPoolForTests();
    createTransportMock.mockReset().mockReturnValue({
      sendMail: sendMailMock,
      verify: vi.fn()
    });
    sendMailMock.mockReset().mockResolvedValue({ messageId: "smtp-message-1" });
  });

  it("marks high-priority SMTP mail without changing the subject", async () => {
    await sendThreadedReply({credentials:normalizeSmtpInput({provider:"gmail",fromEmail:"owner@example.com",smtpUsername:"owner@example.com",smtpPassword:"test"}),to:"recipient@example.com",subject:"Review",text:"Hello",highPriority:true,inReplyTo:"",references:[]});
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({priority:"high",subject:"Review"}));
  });

  it("uses Gmail app-password defaults", () => {
    expect(defaultsForProvider("gmail")).toEqual({
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpSecure: true
    });
  });

  it("uses Outlook STARTTLS defaults", () => {
    expect(defaultsForProvider("outlook")).toEqual({
      smtpHost: "smtp-mail.outlook.com",
      smtpPort: 587,
      smtpSecure: false
    });
  });

  it("ignores custom SMTP overrides and uses provider defaults", () => {
    expect(
      normalizeSmtpInput({
        provider: "outlook",
        fromEmail: " creator@example.com ",
        smtpHost: "smtp.office365.com",
        smtpPort: 587,
        smtpUsername: " creator@example.com ",
        smtpPassword: "secret"
      } as Parameters<typeof normalizeSmtpInput>[0] & { smtpHost: string; smtpPort: number })
    ).toMatchObject({
      provider: "outlook",
      fromEmail: "creator@example.com",
      smtpHost: "smtp-mail.outlook.com",
      smtpPort: 587,
      smtpSecure: false,
      smtpUsername: "creator@example.com"
    });
  });

  it("strips whitespace from app passwords before SMTP verification", () => {
    expect(
      normalizeSmtpInput({
        provider: "gmail",
        fromEmail: "creator@gmail.com",
        smtpUsername: "creator@gmail.com",
        smtpPassword: "abcd efgh ijkl mnop"
      }).smtpPassword
    ).toBe("abcdefghijklmnop");
  });

  it("sends unthreaded verification messages without forcing a Re prefix", async () => {
    await sendThreadedReply({
      credentials: {
        provider: "gmail",
        fromEmail: "creator@gmail.com",
        smtpHost: "smtp.gmail.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "creator@gmail.com",
        smtpPassword: "apppassword"
      },
      to: "creator@gmail.com",
      subject: "Verify your Albarque email forwarding",
      text: "Verification code: route-token",
      inReplyTo: "",
      references: []
    });

    expect(sendMailMock).toHaveBeenCalledWith({
      from: "creator@gmail.com",
      to: "creator@gmail.com",
      subject: "Verify your Albarque email forwarding",
      text: "Verification code: route-token"
    });
  });

  it("adds a Re prefix only for threaded replies", async () => {
    await sendThreadedReply({
      credentials: {
        provider: "gmail",
        fromEmail: "creator@gmail.com",
        smtpHost: "smtp.gmail.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "creator@gmail.com",
        smtpPassword: "apppassword"
      },
      to: "sponsor@example.com",
      subject: "Partnership details",
      text: "Thanks for reaching out.",
      html: "<p>Thanks for reaching out.</p>",
      inReplyTo: "<original@example.com>",
      references: ["<original@example.com>"]
    });

    expect(sendMailMock).toHaveBeenCalledWith({
      from: "creator@gmail.com",
      to: "sponsor@example.com",
      subject: "Re: Partnership details",
      text: "Thanks for reaching out.",
      html: "<p>Thanks for reaching out.</p>",
      inReplyTo: "<original@example.com>",
      references: ["<original@example.com>"]
    });
  });

  it("reuses a warm SMTP transport for consecutive sends with the same credentials", async () => {
    const credentials = {
      provider: "gmail" as const,
      fromEmail: "creator@gmail.com",
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpSecure: true,
      smtpUsername: "creator@gmail.com",
      smtpPassword: "apppassword"
    };

    await sendThreadedReply({ credentials, to: "one@example.com", subject: "One", text: "One", inReplyTo: "", references: [] });
    await sendThreadedReply({ credentials, to: "two@example.com", subject: "Two", text: "Two", inReplyTo: "", references: [] });

    expect(createTransportMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledTimes(2);
  });

  it("uses XOAUTH2 auth when an oauth access token is provided", async () => {
    await sendThreadedReply({
      credentials: {
        provider: "gmail",
        fromEmail: "creator@gmail.com",
        smtpHost: "smtp.gmail.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "creator@gmail.com",
        smtpPassword: "",
        oauthAccessToken: "oauth-access-token"
      },
      to: "sponsor@example.com",
      subject: "Partnership details",
      text: "Thanks for reaching out.",
      inReplyTo: "",
      references: []
    });

    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          type: "OAuth2",
          user: "creator@gmail.com",
          accessToken: "oauth-access-token"
        }
      })
    );
  });
});
