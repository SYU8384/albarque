import { afterEach, describe, expect, it, vi } from "vitest";
import {
  headersFromReceivedEmail,
  normalizeReceivedEmailBody,
  normalizeStoredEmailBody,
  retrieveReceivedAttachments
} from "./resend-inbound";

describe("Resend support attachments", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("downloads every listed attachment as bytes and follows pagination", async () => {
    vi.stubEnv("RESEND_API_KEY", "test-send-key");
    vi.stubEnv("RESEND_RECEIVING_API_KEY", "test-receive-key");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "test-webhook-key");
    const remote = (id: string) => ({
      id, filename: id + ".png", content_type: "image/png", content_disposition: "attachment",
      download_url: "https://resend.test/" + id
    });
    const fetchMock = vi.fn(async (url: string | URL) => {
      const href = String(url);
      if (href.includes("api.resend.com")) {
        const after = new URL(href).searchParams.get("after");
        return Response.json(after
          ? { object: "list", has_more: false, data: [remote("second")] }
          : { object: "list", has_more: true, data: [remote("first")] });
      }
      return new Response(new Uint8Array(href.endsWith("first") ? [0xff, 0x00] : [0x00, 0xff]));
    });
    vi.stubGlobal("fetch", fetchMock);
    const email = { id: "email_received_fixture", attachments: [{ id: "first" }, { id: "second" }] } as never;

    await expect(retrieveReceivedAttachments(email)).resolves.toEqual([
      { filename: "first.png", contentType: "image/png", content: Buffer.from([0xff, 0x00]) },
      { filename: "second.png", contentType: "image/png", content: Buffer.from([0x00, 0xff]) }
    ]);
  });
});

describe("Resend inbound body normalization", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses raw ISO-2022-JP MIME bodies into Unicode text", async () => {
    const raw = [
      "From: sender@example.com",
      "To: receiver@example.com",
      "Subject: =?ISO-2022-JP?B?GyRCJCIbKEI=?=",
      "Content-Type: text/plain; charset=ISO-2022-JP",
      "Content-Transfer-Encoding: 7bit",
      "",
      "\x1b$B$\"\x1b(B"
    ].join("\r\n");
    const fetchMock = vi.fn().mockResolvedValue(new Response(raw, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const normalized = await normalizeReceivedEmailBody({
      id: "email_received_123",
      text: "\x1b$B$\"\x1b(B",
      html: null,
      raw: {
        download_url: "https://resend.test/raw",
        expires_at: "2026-06-19T10:00:00Z"
      }
    });

    expect(fetchMock).toHaveBeenCalledWith("https://resend.test/raw");
    expect(normalized.text).toBe("あ\n");
    expect(normalized.html).toBeUndefined();
  });

  it("falls back to Resend-provided text and html when raw content is unavailable", async () => {
    const normalized = await normalizeReceivedEmailBody({
      id: "email_received_123",
      text: "Plain fallback",
      html: "<p>Plain fallback</p>",
      raw: null
    });

    expect(normalized).toEqual({
      text: "Plain fallback",
      html: "<p>Plain fallback</p>"
    });
  });

  it("decodes stored ISO-2022-JP escape text in fallback bodies", async () => {
    const normalized = await normalizeReceivedEmailBody({
      id: "email_received_123",
      text: "\x1b$B$\"\x1b(B",
      html: "<p>\x1b$B$\"\x1b(B</p>",
      raw: null
    });

    expect(normalized).toEqual({
      text: "あ",
      html: "<p>あ</p>"
    });
  });

  it("leaves normal UTF-8 text unchanged", () => {
    expect(normalizeStoredEmailBody("Hello こんにちは")).toBe("Hello こんにちは");
  });

  it("extracts authenticated sender and mailing-list identity headers", () => {
    const headers = headersFromReceivedEmail({
      id: "email_received_123",
      from: "Creator Weekly <bounce@mailer.example>",
      subject: "Fwd: Partnership digest",
      text: "---------- Forwarded message ---------",
      headers: {
        "Return-Path": "<bounce@mailer.example>",
        "Authentication-Results": "mx.example; spf=pass smtp.mailfrom=mailer.example; dkim=pass header.d=mailer.example; dmarc=pass",
        "List-ID": "Creator Weekly <creator.weekly.example>",
        "List-Unsubscribe": "<mailto:unsubscribe@example.com>",
        Precedence: "bulk",
        References: "<thread-1@example.com>",
        "In-Reply-To": "<reply-1@example.com>"
      }
    } as never);

    expect(headers).toMatchObject({
      references: ["<thread-1@example.com>"],
      inReplyTo: "<reply-1@example.com>",
      normalizedFromEmail: "bounce@mailer.example",
      returnPath: "bounce@mailer.example",
      dkimDomain: "mailer.example",
      spfResult: "pass",
      dmarcResult: "pass",
      listId: "creator.weekly.example",
      listUnsubscribe: "<mailto:unsubscribe@example.com>",
      forwardingSource: "manual_forward"
    });
    expect(headers.bulkIndicators).toEqual(expect.arrayContaining(["list_id", "list_unsubscribe", "precedence:bulk"]));
  });

  it("normalizes unavailable DKIM domain sentinels as absent", () => {
    const headers = headersFromReceivedEmail({
      id: "email_received_456",
      from: "Office <office@hollin.jp>",
      subject: "Seminar",
      text: "Details",
      headers: {
        "Authentication-Results": "mx.example; spf=pass smtp.mailfrom=office@hollin.jp; dkim=none header.d=none; dmarc=fail"
      }
    } as never);

    expect(headers.dkimDomain).toBeUndefined();
    expect(headers.spfResult).toBe("pass");
  });
});
