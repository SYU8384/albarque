import { addressParser } from "postal-mime";
import type { GetReceivingEmailResponseSuccess } from "resend";
import { EmailServiceConfigError, type EmailServerEnv, getEmailDomain, getResendFromEmail } from "./email-config";
import { normalizeFullEmailBody } from "@/lib/email-body-text";
import { sanitizeEmailHtmlBody } from "@/lib/email-html-sanitizer";
import { extractEmailAddress } from "./email-routing";
import { createResendClient, getHeader, normalizeReceivedEmailBody, retrieveReceivedAttachments } from "./resend-inbound";
import { isSupportVerificationMail, SUPPORT_FORWARD_INTRO, SUPPORT_SUBJECT_PREFIX, SUPPORT_VERIFICATION_SUBJECT_PREFIX } from "./support-verification-mail";

const CONTACTS = [
  { kind: "privacy", localPart: "privacy", destinationEnvKey: "ALBARQUE_PRIVACY_CONTACT_EMAIL" },
  { kind: "support", localPart: "support", destinationEnvKey: "ALBARQUE_SUPPORT_CONTACT_EMAIL" }
] as const;

type ContactKind = (typeof CONTACTS)[number]["kind"];

export type ContactForwardResult =
  | { forwarded: false }
  | { forwarded: true; contact: ContactKind; messageId: string };

export async function forwardContactEmail(
  email: GetReceivingEmailResponseSuccess,
  env: EmailServerEnv = process.env
): Promise<ContactForwardResult> {
  const domain = getEmailDomain(env).toLowerCase();
  const recipients = [...email.to, ...(email.cc ?? []), ...(email.bcc ?? [])];
  const contact = CONTACTS.find(({ localPart }) => recipients.some(
    (recipient) => normalizeAddress(recipient) === `${localPart}@${domain}`
  ));

  if (!contact) {
    return { forwarded: false };
  }

  const destination = normalizeAddress(env[contact.destinationEnvKey] ?? "");
  if (!destination.includes("@")) {
    throw new EmailServiceConfigError(
      `${contact.destinationEnvKey} is required to forward ${contact.kind} contact mail.`
    );
  }

  const body = await normalizeReceivedEmailBody(email);
  const support = contact.kind === "support";
  const supportReplies = support ? supportReplyAddresses(email) : [];
  const originalSender = normalizeAddress(email.from);
  const replyTo = supportReplies.length ? supportReplies : originalSender;
  const originalSubject = singleLine(email.subject) || "(no subject)";
  const originalText = body.text || (support ? normalizeFullEmailBody({ htmlBody: body.html }) : "");
  const verification = support && isSupportVerificationMail({
    from: email.from,
    subject: originalSubject,
    text: originalText,
    html: body.html
  }, getHeader(email.headers ?? {}, "Auto-Submitted"));
  const subjectPrefix = support
    ? verification ? SUPPORT_VERIFICATION_SUBJECT_PREFIX : SUPPORT_SUBJECT_PREFIX
    : "[Albarque privacy]";
  const intro = [
    support ? SUPPORT_FORWARD_INTRO : "Forwarded privacy contact message received by Albarque.",
    "From: " + singleLine(email.from),
    "To: " + recipients.map(singleLine).join(", "),
    "Subject: " + singleLine(email.subject)
  ].join("\n");

  const attachments = support ? await retrieveReceivedAttachments(email) : [];
  const inlineContentIds = Object.fromEntries(attachments.flatMap(({ contentId }) =>
    contentId ? [[contentId.toLowerCase(), contentId]] : []
  ));
  const html = support && body.html
    ? sanitizeEmailHtmlBody(body.html, { allowRemoteImages: false, forwardInlineImageContentIds: inlineContentIds }).html
    : undefined;

  const response = await createResendClient().emails.send({
    from: support ? "Albarque Support <support@" + domain + ">" : getResendFromEmail(env),
    to: destination,
    ...(Array.isArray(replyTo) || replyTo.includes("@") ? { replyTo } : {}),
    subject: subjectPrefix + " " + originalSubject,
    text: intro + "\n\n" + (originalText || "(No text body supplied.)"),
    ...(html ? { html: "<pre>" + escapeHtml(intro) + "</pre><hr>" + html } : {}),
    ...(attachments.length ? {
      attachments: attachments.map(({ contentId, ...attachment }) =>
        contentId && html?.includes("cid:" + contentId) ? { ...attachment, contentId } : attachment
      )
    } : {})
  }, {
    idempotencyKey: `albarque-contact-${contact.kind}-forward-${email.id}`
  });

  if (response.error || !response.data) {
    throw new Error(response.error?.message ?? `Unable to forward ${contact.kind} contact mail through Resend.`);
  }

  return { forwarded: true, contact: contact.kind, messageId: response.data.id };
}

function supportReplyAddresses(email: GetReceivingEmailResponseSuccess) {
  const addresses = (email.reply_to ?? []).map(singleLine).filter((address) => normalizeAddress(address).includes("@"));
  if (addresses.length) return addresses;

  const header = getHeader(email.headers ?? {}, "Reply-To");
  return addressParser(singleLine(header), { flatten: true }).flatMap(({ address }) =>
    address?.includes("@") ? [address] : []
  );
}

function normalizeAddress(value: string) {
  return extractEmailAddress(value).trim().toLowerCase();
}

function singleLine(value?: string | null) {
  return (value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
