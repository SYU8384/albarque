import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMock = vi.fn();

vi.mock("./resend-inbound", () => ({
  createResendClient: () => ({
    emails: {
      send: sendMock
    }
  })
}));

describe("Resend outbound replies", () => {
  beforeEach(() => {
    vi.resetModules();
    sendMock.mockReset();
    delete process.env.ALBARQUE_RESEND_FROM_EMAIL;
    process.env.ALBARQUE_EMAIL_DOMAIN = "albarque.com";
  });

  it("sends threaded replies from Albarque with Reply-To set to the connector address", async () => {
    sendMock.mockResolvedValue({ data: { id: "email_resend_123" } });
    const { sendResendThreadedReply } = await import("./resend-outbound");

    const sentId = await sendResendThreadedReply({
      fromEmail: "creator@gmail.com",
      to: "sponsor@example.com",
      subject: "Campaign brief",
      text: "Thanks for the details.",
      html: "<p>Thanks for the details.</p>",
      inReplyTo: "<original@example.com>",
      references: ["<thread-root@example.com>", "<original@example.com>"]
    });

    expect(sentId).toBe("email_resend_123");
    expect(sendMock).toHaveBeenCalledWith({
      from: "Albarque <manager@albarque.com>",
      to: "sponsor@example.com",
      replyTo: "creator@gmail.com",
      subject: "Re: Campaign brief",
      text: "Thanks for the details.",
      html: "<p>Thanks for the details.</p>",
      headers: {
        "In-Reply-To": "<original@example.com>",
        References: "<thread-root@example.com> <original@example.com>"
      }
    });
  });

  it("allows an explicit Resend sender override", async () => {
    process.env.ALBARQUE_RESEND_FROM_EMAIL = "Desk <desk@example.com>";
    sendMock.mockResolvedValue({ data: { id: "email_resend_456" } });
    const { sendResendThreadedReply } = await import("./resend-outbound");

    await sendResendThreadedReply({
      fromEmail: "creator@gmail.com",
      to: "sponsor@example.com",
      subject: "Re: Campaign brief",
      text: "Already has reply prefix.",
      inReplyTo: "",
      references: []
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "Desk <desk@example.com>",
        subject: "Re: Campaign brief",
        headers: {}
      })
    );
  });
});

it("preserves threading while adding high importance",async()=>{
 sendMock.mockReset().mockResolvedValue({data:{id:"priority"}});
 const {sendResendThreadedReply}=await import("./resend-outbound");
 await sendResendThreadedReply({fromEmail:"owner@example.com",to:"recipient@example.com",subject:"Review",text:"Hello",highPriority:true,inReplyTo:"<original@example.com>",references:["<original@example.com>"]});
 expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({headers:{Importance:"high","X-Priority":"1","X-MSMail-Priority":"High","In-Reply-To":"<original@example.com>",References:"<original@example.com>"}}));
});
