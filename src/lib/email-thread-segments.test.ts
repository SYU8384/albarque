import { describe, expect, it } from "vitest";
import { splitEmailThreadText } from "./email-thread-segments";

describe("splitEmailThreadText", () => {
  it("keeps ordinary email text as one segment", () => {
    expect(splitEmailThreadText("Hi there,\n\nCan you send the file?")).toEqual([
      { id: "current", bodyText: "Hi there,\n\nCan you send the file?" }
    ]);
  });

  it("terminates when a body opens with blank lines directly above a forwarded header", () => {
    // Regression: rewinding over the leading blank lines never moved past index 1 and looped
    // forever, hanging mail sync and triage on any such message (2026-11-20).
    for (const lead of ["\n", "\n\n", "\r\n\r\n", "\n>\n", "\n \n_____\n"]) {
      const body = `${lead}-----Original Message-----\nFrom: Sender <sender@example.com>\nSent: Thursday, November 19, 2026 11:58 PM\nTo: Reader <reader@example.com>\nSubject: Minutes\n\nPlease see the attached minutes.`;
      const segments = splitEmailThreadText(body);
      expect(segments.length).toBeGreaterThan(0);
      expect(segments.some((segment) => segment.bodyText.includes("Please see the attached minutes."))).toBe(true);
    }
    for (const lead of ["\n", "\n\n"]) {
      const forwarded = `${lead}From: Sender <sender@example.com>\nSent: Thursday, November 19, 2026 11:58 PM\nTo: Reader <reader@example.com>\nSubject: Minutes\n\nBody text.`;
      expect(splitEmailThreadText(forwarded).length).toBeGreaterThan(0);
    }
  });

  it("splits Apple Mail style wrote headers into sender turns", () => {
    const segments = splitEmailThreadText([
      "Hi Wen,",
      "I cancelled for next week.",
      "",
      "On Jul 2, 2026, at 11:50 AM, LIN, Wen <linwen@ruri.hollin.jp> wrote:",
      "",
      "Dear Professor Prescott",
      "",
      "Sorry for contacting you late."
    ].join("\n"));

    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      id: "current",
      bodyText: "Hi Wen,\nI cancelled for next week."
    });
    expect(segments[1]).toMatchObject({
      id: "quoted-1",
      fromLabel: "LIN, Wen",
      fromEmail: "linwen@ruri.hollin.jp",
      bodyText: "Dear Professor Prescott\n\nSorry for contacting you late."
    });
  });

  it("splits Outlook original-message headers", () => {
    const segments = splitEmailThreadText([
      "Thanks, I will review this.",
      "",
      "-----Original Message-----",
      "From: Brand Team <brand@example.com>",
      "Sent: Thursday, July 2, 2026 10:15 AM",
      "To: Creator <creator@example.com>",
      "Subject: Campaign",
      "",
      "Can we book a campaign?"
    ].join("\n"));

    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({
      fromLabel: "Brand Team",
      fromEmail: "brand@example.com",
      bodyText: "Can we book a campaign?"
    });
  });

  it("supports nested reply history", () => {
    const segments = splitEmailThreadText([
      "Latest reply.",
      "",
      "On Jul 3, 2026, Pat <pat@example.com> wrote:",
      "Middle reply.",
      "",
      "On Jul 2, 2026, Lee <lee@example.com> wrote:",
      "First reply."
    ].join("\n"));

    expect(segments.map((segment) => segment.fromEmail ?? "current")).toEqual([
      "current",
      "pat@example.com",
      "lee@example.com"
    ]);
  });

  it("splits Outlook headers separated by blank lines from HTML-to-text conversion", () => {
    const segments = splitEmailThreadText([
      "Got it, thanks!",
      "",
      "From: Daichi Morita <morita.daichi@gmail.com>",
      "",
      "Sent: Tuesday, November 10, 2026 5:46 PM",
      "",
      "To: Yifan Xu <wenlin2@gmail.com>; linwen@gmail.com <linwen@gmail.com>",
      "",
      "Subject: Re: Fwd: RA in projects on China",
      "",
      "周さん",
      "おしらせありがとう。",
    ].join("\n"));

    expect(segments).toHaveLength(2);
    expect(segments[0].bodyText).toBe("Got it, thanks!");
    expect(segments[1]).toMatchObject({
      fromLabel: "Daichi Morita",
      fromEmail: "morita.daichi@gmail.com",
      bodyText: "周さん\nおしらせありがとう。",
    });
    expect(segments[1].headerText).toContain("Sent: Tuesday, November 10, 2026 5:46 PM");
    expect(segments[1].headerText).toContain("Subject: Re: Fwd: RA in projects on China");
  });

  it("splits Thunderbird bold headers, Forwarded Message leading Subject/Date, dividers, and wrapped wrote headers", () => {
    const segments = splitEmailThreadText([
      "手続きが完了したようですね。",
      "________________________________",
      "*From:* Daichi Morita <_morita@example.com_ <mailto:morita@example.com>>",
      "*Sent:* Tuesday, November 10, 2026 5:46 PM",
      "*To:* Yifan Xu <wenlin2@example.com>;",
      "linwen@example.com <linwen@example.com>",
      "*Subject:* Re: Fwd: RA",
      "",
      "周さん、ありがとう。",
      "",
      "------------------------------------------------------------------------",
      "-------- Forwarded Message --------",
      "*Subject:*",
      "",
      "RE: RA",
      "*Date:*",
      "",
      "Tue, 10 Nov 2026 08:36:29 +0000",
      "*From:*",
      "",
      "UEDA Mika <m_ueda@hollin.jp> <mailto:m_ueda@hollin.jp>",
      "*To:*",
      "",
      "morita@example.com",
      "",
      "同意メールをお送りください。",
      "",
      "On May 19, 2026, at 10:28,",
      "Wen LIN",
      "_<wen@example.com>_",
      "<mailto:wen@example.com> wrote:",
      "Yes, 2pm works.",
    ].join("\n"));

    expect(segments).toHaveLength(4);
    expect(segments[0]).toEqual({ id: "current", bodyText: "手続きが完了したようですね。" });
    expect(segments[1]).toMatchObject({
      fromLabel: "Daichi Morita",
      fromEmail: "morita@example.com",
      bodyText: "周さん、ありがとう。",
    });
    expect(segments[2]).toMatchObject({
      fromLabel: "UEDA Mika",
      fromEmail: "m_ueda@hollin.jp",
      bodyText: "同意メールをお送りください。",
    });
    expect(segments[3]).toMatchObject({
      fromLabel: "Wen LIN",
      fromEmail: "wen@example.com",
      bodyText: "Yes, 2pm works.",
    });
  });
});
