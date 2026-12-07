"use client";
import { lazy, Suspense } from "react";
import { useLocale } from "next-intl";
import { sentMailStatus } from "@/lib/email-delivery-status";
import { splitForwardDraft } from "@/lib/email-forward-draft-body";
import { SentConversationStatus } from "@/components/email/SentConversationStatus";

import { MailboxDate } from "./mailbox-date";
import { EmailDeliveryStatus } from "@/components/email/EmailDeliveryStatus";
import type { PendingEmailDraft } from "@/lib/types";
import { formatAttachmentSize } from "./inbox-format";
export { RecipientInput, toComposeRecipients, mergeComposeRecipients } from "./recipient-input";
export type { ComposeRecipient } from "./recipient-input";

const FormattedBody = lazy(() => import("./email-format-preview"));

function MailboxSentStatus({ message }: { message: PendingEmailDraft }) {
  const status = sentMailStatus(message, useLocale());
  return <p role="status" className="email-status"><strong>{status.label}</strong>{` · ${status.detail}`}</p>;
}

export function SentMessageDetail({ message, userId }: { message: PendingEmailDraft; userId?: string }) {
  const forward = message.draftKind === "forward" ? splitForwardDraft(message.suggestedReply) : null;
  const plainBody = <div>{message.suggestedReply}</div>;
  return (
    <section
      className="om-sent-message-detail"
      aria-label={`Sent message: ${message.subject || "(no subject)"}`}
    >
      <div className="om-sent-message-summary">
        <h3>{message.subject || "(no subject)"}</h3>
        <dl>
          <div>
            <dt>From</dt>
            <dd>
              {message.fromName || message.senderEmail || message.fromEmail}
            </dd>
          </div>
          <div>
            <dt>To</dt>
            <dd>
              {(message.toEmails ?? [message.toEmail])
                .filter(Boolean)
                .join(", ") || "No recipient"}
            </dd>
          </div>
          {message.ccEmails?.length ? (
            <div>
              <dt>Cc</dt>
              <dd>{message.ccEmails.join(", ")}</dd>
            </div>
          ) : null}
          {message.bccEmails?.length ? (
            <div>
              <dt>Bcc</dt>
              <dd>{message.bccEmails.join(", ")}</dd>
            </div>
          ) : null}
          {message.highPriority ? <div><dt>Importance</dt><dd>High</dd></div> : null}
          <div>
            <dt>Delivery</dt>
            <dd>
              {message.origin === "mailbox" ? <MailboxSentStatus message={message} /> : <EmailDeliveryStatus state={message.state} />}
              {message.sendMethod
                ? ` · ${message.sendMethod.toUpperCase()}`
                : ""}
            </dd>
          </div>
          <div>
            <dt>Sent</dt>
            <dd><MailboxDate item={message} mailbox="sent" full /></dd>
          </div>
        </dl>
      </div>
      {userId && message.origin !== "mailbox" && ["sent","delivered"].includes(message.state) && <SentConversationStatus key={`${userId}:${message.id}`} draftId={message.id} />}
      <div className="om-sent-message-body">
        {message.draftKind === "forward" && !forward ? plainBody : (
          <Suspense fallback={plainBody}>
            <FormattedBody text={forward?.note ?? message.suggestedReply} />
            {forward ? <div>{forward.original}</div> : null}
          </Suspense>
        )}
      </div>
      {message.attachments.length ? (
        <div className="om-sent-message-attachments" aria-label="Attachments">
          <strong>Attachments</strong>
          <ul>
            {message.attachments.map((attachment) => (
              <li key={attachment.id}>
                {attachment.filename}
                {attachment.size !== undefined
                  ? ` (${formatAttachmentSize(attachment.size)})`
                  : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
