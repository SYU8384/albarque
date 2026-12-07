import { afterEach, describe, expect, it, vi } from "vitest";
import { GmailApiSendError, sendGmailApiMessage } from "./gmail-outbound";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sendGmailApiMessage", () => {
  it("sends a MIME message through the Gmail API", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "gmail-message-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendGmailApiMessage({
      accessToken: "access-token",
      from: "Creator <creator@example.com>",
      to: "recipient@example.com",
      cc: ["copy@example.com"],
      subject: "Hello",
      text: "Plain text",
      html: "<p>Plain text</p>",
      attachments: [{ filename: "brief.txt", content: Buffer.from("attachment"), contentType: "text/plain" }],
      inReplyTo: "<original@example.com>",
      references: ["<first@example.com>", "<original@example.com>"]
    })).resolves.toBe("gmail-message-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(init.headers).toMatchObject({ authorization: "Bearer access-token" });
    const raw = Buffer.from(JSON.parse(String(init.body)).raw, "base64url").toString("utf8");
    expect(raw).toContain("To: recipient@example.com");
    expect(raw).toContain("Cc: copy@example.com");
    expect(raw).toContain("Subject: Hello");
    expect(raw).toContain("In-Reply-To: <original@example.com>");
  });

  it("returns a typed error for a rejected Gmail API request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("forbidden", { status: 403 })));

    await expect(sendGmailApiMessage({
      accessToken: "access-token",
      from: "creator@example.com",
      to: "recipient@example.com",
      subject: "Hello",
      text: "Plain text"
    })).rejects.toMatchObject({ name: GmailApiSendError.name, status: 403 });
  });
});

it.each([true, false])("encodes recipient-visible priority only when selected (%s)", async highPriority => {
 const fetchMock = vi.fn().mockResolvedValue(Response.json({id:"sent"})); vi.stubGlobal("fetch",fetchMock);
 await sendGmailApiMessage({accessToken:"token",from:"owner@example.com",to:"recipient@example.com",subject:"Review",text:"Hello",highPriority});
 const raw=Buffer.from(JSON.parse(fetchMock.mock.calls[0][1].body).raw,"base64url").toString("utf8");
 if(highPriority) { expect(raw).toMatch(/Importance: High/i);expect(raw).toMatch(/X-Priority: 1/); }
 else expect(raw).not.toMatch(/Importance:|X-Priority:/i);
});
