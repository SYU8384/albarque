import { Resend, type Attachment, type GetReceivingEmailResponseSuccess } from "resend";
import { resolveAttachmentFilename } from "@/lib/email-attachments";
import PostalMime from "postal-mime";
import type { EmailAttachmentSummary } from "@/lib/types";
import { getAttachmentTextLimit, requireResendEnv } from "./email-config";
import { normalizeEmailDomain as normalizeDomain } from "./email-domain";
import { extractEmailAddress, parseReferencesHeader } from "./email-routing";

const textLikeTypes = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/xml",
  "text/xml"
]);

export function createResendClient() {
  return new Resend(requireResendEnv().apiKey);
}

function createResendReceivingClient() {
  return new Resend(requireResendEnv().receivingApiKey);
}

export function verifyResendWebhook(rawPayload: string, headers: Headers) {
  const { webhookSecret } = requireResendEnv();
  const resend = createResendClient();

  return resend.webhooks.verify({
    payload: rawPayload,
    headers: {
      id: headers.get("svix-id") ?? "",
      timestamp: headers.get("svix-timestamp") ?? "",
      signature: headers.get("svix-signature") ?? ""
    },
    webhookSecret
  });
}

export async function retrieveReceivedEmail(resendEmailId: string) {
  const response = await createResendReceivingClient().emails.receiving.get(resendEmailId);

  if (response.error || !response.data) {
    throw new Error(response.error?.message ?? "Unable to retrieve received email from Resend.");
  }

  return response.data;
}

export async function retrieveReceivedAttachments(email: GetReceivingEmailResponseSuccess): Promise<Attachment[]> {
  if (!email.attachments.length) return [];

  const service = createResendReceivingClient().emails.receiving.attachments;
  const remaining = new Set(email.attachments.map(({ id }) => id));
  const attachments: Attachment[] = [];
  let after: string | undefined;
  do {
    const page = await service.list({ emailId: email.id, limit: 100, after });
    if (page.error || !page.data) throw new Error("Unable to retrieve support attachment metadata.");

    for (const attachment of page.data.data) {
      if (!remaining.delete(attachment.id)) continue;
      const response = await fetch(attachment.download_url);
      if (!response.ok) throw new Error("Unable to download a support attachment.");
      const filename = resolveAttachmentFilename(attachment.filename);
      const contentId = attachment.content_id?.trim().replace(/^<|>$/g, "");
      attachments.push({
        content: Buffer.from(await response.arrayBuffer()),
        filename,
        contentType: attachment.content_type,
        ...(attachment.content_disposition === "inline" && contentId ? { contentId } : {})
      });
    }

    const next = page.data.data.at(-1)?.id;
    after = page.data.has_more && next !== after ? next : undefined;
  } while (remaining.size > 0 && after);
  if (remaining.size) throw new Error("Some support attachments are missing from Resend.");

  return attachments;
}

export type NormalizedInboundEmailBody = {
  text: string;
  html?: string;
};

type ReceivedEmailBodySource = Pick<GetReceivingEmailResponseSuccess, "id" | "text" | "html" | "raw">;

const ISO_2022_JP_ESCAPE_PATTERN = /\x1b(?:\$[@B]|\([BJ])/;

export async function normalizeReceivedEmailBody(email: ReceivedEmailBodySource): Promise<NormalizedInboundEmailBody> {
  const fallback = {
    text: normalizeStoredEmailBody(email.text ?? ""),
    html: normalizeOptionalStoredEmailBody(email.html)
  };

  if (!email.raw?.download_url) {
    return fallback;
  }

  try {
    const response = await fetch(email.raw.download_url);
    if (!response.ok) {
      return fallback;
    }

    const parsed = await PostalMime.parse(await response.arrayBuffer());

    return {
      text: normalizeStoredEmailBody(parsed.text ?? fallback.text),
      html: normalizeOptionalStoredEmailBody(parsed.html ?? fallback.html)
    };
  } catch {
    return fallback;
  }
}

export function normalizeStoredEmailBody(value: string) {
  if (!containsIso2022JpEscapeSequences(value)) {
    return value;
  }

  try {
    return new TextDecoder("iso-2022-jp").decode(asSingleByteText(value));
  } catch {
    return value;
  }
}

function containsIso2022JpEscapeSequences(value: string) {
  return ISO_2022_JP_ESCAPE_PATTERN.test(value);
}

function normalizeOptionalStoredEmailBody(value?: string | null) {
  if (value === undefined || value === null) {
    return undefined;
  }

  return normalizeStoredEmailBody(value);
}

function asSingleByteText(value: string) {
  const bytes = new Uint8Array(value.length);

  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }

  return bytes;
}

export async function summarizeInboundAttachments(email: GetReceivingEmailResponseSuccess) {
  if (email.attachments.length === 0) {
    return [];
  }

  const resend = createResendReceivingClient();
  const list = await resend.emails.receiving.attachments.list({ emailId: email.id });

  if (list.error || !list.data) {
    return email.attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename ?? "attachment",
      contentType: attachment.content_type,
      disposition: attachment.content_disposition ?? undefined,
      skippedReason: "Attachment metadata is available, but signed attachment URLs could not be retrieved."
    }));
  }

  const limit = getAttachmentTextLimit();
  const summaries: EmailAttachmentSummary[] = [];

  for (const attachment of list.data.data) {
    const base: EmailAttachmentSummary = {
      id: attachment.id,
      filename: attachment.filename || "attachment",
      contentType: attachment.content_type,
      size: attachment.size,
      disposition: attachment.content_disposition,
      downloadUrl: attachment.download_url
    };

    if (!textLikeTypes.has(attachment.content_type)) {
      summaries.push({ ...base, skippedReason: "Preview skipped for non-text attachment." });
      continue;
    }

    if (attachment.size > limit) {
      summaries.push({ ...base, skippedReason: "Preview skipped because attachment exceeds text preview size limit." });
      continue;
    }

    try {
      const response = await fetch(attachment.download_url);
      const text = await response.text();
      const preview = text.slice(0, 2000);

      summaries.push({
        ...base,
        preview,
        previewTruncated: text.length > preview.length
      });
    } catch {
      summaries.push({ ...base, skippedReason: "Preview skipped because attachment download failed." });
    }
  }

  return summaries;
}

export function headersFromReceivedEmail(email: GetReceivingEmailResponseSuccess) {
  const headers = email.headers ?? {};
  const references = getHeader(headers, "References");
  const inReplyTo = getHeader(headers, "In-Reply-To");
  const authenticationResults = getHeader(headers, "Authentication-Results") ?? "";
  const returnPath = normalizeEmailAddress(getHeader(headers, "Return-Path"));
  const listId = normalizeListId(getHeader(headers, "List-ID") ?? getHeader(headers, "List-Id"));
  const listUnsubscribe = getHeader(headers, "List-Unsubscribe");
  const dkimDomain = normalizeDomain(
    /\bheader\.d=([^\s;]+)/i.exec(authenticationResults)?.[1] ??
    /\bd=([^;\s]+)/i.exec(getHeader(headers, "DKIM-Signature") ?? "")?.[1]
  );
  const spfResult = normalizeAuthResult(/\bspf=(pass|fail|softfail|neutral|temperror|permerror|none)\b/i.exec(authenticationResults)?.[1]);
  const dmarcResult = normalizeAuthResult(/\bdmarc=(pass|fail|bestguesspass|temperror|permerror|none)\b/i.exec(authenticationResults)?.[1]);
  const bulkIndicators = inferBulkIndicators(headers, listId);

  return {
    references: parseReferencesHeader(references),
    inReplyTo,
    normalizedFromEmail: normalizeEmailAddress(email.from),
    returnPath,
    dkimDomain,
    spfResult,
    dmarcResult,
    listId,
    listUnsubscribe,
    bulkIndicators,
    forwardingSource: inferForwardingSource(headers, email.subject, email.text)
  };
}

export function getHeader(headers: Record<string, string | undefined>, name: string) {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (direct) return direct;
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found?.[1];
}

function normalizeEmailAddress(value?: string | null) {
  if (!value) return undefined;
  const email = extractEmailAddress(value).toLowerCase();
  return email.includes("@") ? email : undefined;
}

function normalizeListId(value?: string | null) {
  if (!value) return undefined;
  const angle = /<([^>]+)>/.exec(value)?.[1];
  return (angle ?? value).trim().toLowerCase().replace(/\s+/g, " ") || undefined;
}

function normalizeAuthResult(value?: string | null) {
  return value?.trim().toLowerCase();
}

function inferBulkIndicators(headers: Record<string, string | undefined>, listId?: string) {
  const indicators = new Set<string>();
  const precedence = getHeader(headers, "Precedence")?.toLowerCase();
  const autoSubmitted = getHeader(headers, "Auto-Submitted")?.toLowerCase();
  const listUnsubscribe = getHeader(headers, "List-Unsubscribe");

  if (listId) indicators.add("list_id");
  if (listUnsubscribe) indicators.add("list_unsubscribe");
  if (precedence && /\b(bulk|list|junk)\b/.test(precedence)) indicators.add(`precedence:${precedence}`);
  if (autoSubmitted && autoSubmitted !== "no") indicators.add(`auto_submitted:${autoSubmitted}`);
  if (getHeader(headers, "X-Auto-Response-Suppress")) indicators.add("auto_response_suppress");

  return Array.from(indicators);
}

function inferForwardingSource(
  headers: Record<string, string | undefined>,
  subject?: string | null,
  text?: string | null
) {
  const deliveredTo = getHeader(headers, "Delivered-To");
  const xForwardedTo = getHeader(headers, "X-Forwarded-To");
  const xForwardedFor = getHeader(headers, "X-Forwarded-For");
  const combined = `${subject ?? ""}\n${text ?? ""}`.toLowerCase();

  if (/^\s*(fw|fwd):/i.test(subject ?? "") || /-{2,}\s*forwarded message\s*-{2,}/i.test(combined)) {
    return "manual_forward" as const;
  }
  if (xForwardedTo || xForwardedFor || deliveredTo) {
    return "automatic_forward" as const;
  }
  return "unknown" as const;
}
