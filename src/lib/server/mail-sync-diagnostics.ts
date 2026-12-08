import { MailAccountError } from "./mail-accounts";

const providerReasons: Record<string, string> = {
  insufficientPermissions: "INSUFFICIENT_PERMISSIONS",
  rateLimitExceeded: "RATE_LIMIT",
  userRateLimitExceeded: "USER_RATE_LIMIT",
  dailyLimitExceeded: "DAILY_LIMIT",
  quotaExceeded: "QUOTA",
  accessNotConfigured: "API_DISABLED",
  forbidden: "FORBIDDEN",
  ErrorAccessDenied: "ACCESS_DENIED",
  InvalidAuthenticationToken: "INVALID_AUTHENTICATION_TOKEN",
};

/** Never retain provider prose: it may contain mailbox data or credentials. */
export async function mailProviderFailureCode(response: Response) {
  let reason: string | undefined;
  try {
    const body = await response.clone().json();
    const candidate = body?.error?.errors?.[0]?.reason ?? body?.error?.code;
    if (typeof candidate === "string" && Object.hasOwn(providerReasons, candidate)) reason = providerReasons[candidate];
  } catch { /* HTML gateways and empty responses still retain the HTTP status. */ }
  return `MAIL_PROVIDER_HTTP_${response.status}${reason ? "_" + reason : ""}`;
}

export type MailSyncPhase = "authorization" | "queued_actions" | "folders" | "folder_storage" | "batch_read" | "message_lookup" | "message_import" | "batch_commit" | "sent_reconciliation" | "import_route_lookup" | "mime_parse" | "sent_lineage" | "mail_routing" | "persistence_lookup";

/** Only fixed categories and allowlisted codes leave the server-side error. */
export function mailSyncFailureMetadata(phase: MailSyncPhase, error: unknown) {
  const providerCode = error instanceof MailAccountError && /^MAIL_PROVIDER_HTTP_[45][0-9]{2}(?:_(?:INSUFFICIENT_PERMISSIONS|RATE_LIMIT|USER_RATE_LIMIT|DAILY_LIMIT|QUOTA|API_DISABLED|FORBIDDEN|ACCESS_DENIED|INVALID_AUTHENTICATION_TOKEN))?$/.test(error.code ?? "") ? error.code : undefined;
  const transportTimeoutCodes = ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "ETIMEOUT", "ETIMEDOUT"];
  const transportFailureCodes = ["NoConnection", "ClosedAfterConnectTLS", "ClosedAfterConnectText", "ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT"];
  const candidateCode = error instanceof Error && "code" in error ? error.code : undefined;
  const transportCode = typeof candidateCode === "string" && [...transportTimeoutCodes, ...transportFailureCodes].includes(candidateCode) ? candidateCode : undefined;
  const message = error instanceof Error ? error.message : "";
  const knownErrors: Record<string, string> = {
    "Mailbox owner mismatch.": "MAILBOX_OWNER_MISMATCH",
    "Mailbox lease expired.": "MAILBOX_LEASE_EXPIRED",
    "Message belongs to another mailbox.": "MAILBOX_MESSAGE_CONFLICT",
    "Unable to associate imported message.": "MAILBOX_ASSOCIATION_FAILED",
    "Unable to check sent-mail lineage.": "SENT_LINEAGE_LOOKUP_FAILED",
    "Imported message was not persisted.": "PERSISTED_MESSAGE_LOOKUP_FAILED",
    "Message MIME missing.": "MIME_MISSING",
  };
  const importCode = Object.hasOwn(knownErrors, message) ? knownErrors[message]
    : message.includes('duplicate key value violates unique constraint "email_messages_gmail_message_idx"') ? "GMAIL_MESSAGE_UNIQUENESS"
    : message.includes("invalid input syntax for type timestamp") ? "INVALID_TIMESTAMP"
    : message.includes("unsupported Unicode escape sequence") ? "INVALID_UNICODE"
    : message.includes("Could not find") && message.includes("schema cache") ? "SCHEMA_CACHE_MISMATCH"
    : undefined;
  const errorClass = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError" : undefined;
  const kind = error instanceof MailAccountError && error.status === 413 ? "size_limit"
    : error instanceof MailAccountError && error.status === 401 ? "authorization"
    : providerCode ? "provider"
    : transportCode && transportTimeoutCodes.includes(transportCode) ? "timeout"
    : transportCode ? "transport"
    : (error instanceof Error || error instanceof DOMException) && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout"
    : message === "Mailbox lease expired." || message === "Mailbox batch commit rejected." ? "lease_or_commit"
    : message === "Message MIME missing." ? "mime_missing"
    : phase === "message_import" ? "message_import"
    : "internal";
  return { phase, kind, ...(providerCode || transportCode || importCode ? { code: providerCode ?? transportCode ?? importCode } : {}), ...(errorClass ? { errorClass } : {}), ...(error instanceof MailAccountError ? { status: error.status } : {}) };
}

/** PostgreSQL/PostgREST codes and owned constraint names are metadata, never row data. */
export function mailDatabaseFailureMetadata(error: { code?: unknown; message?: unknown }) {
  const databaseCode = typeof error.code === "string" && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(error.code) ? error.code : "unknown";
  const match = databaseCode !== "unknown" && typeof error.message === "string" ? /constraint "(email_messages_[a-z0-9_]+)"/.exec(error.message) : null;
  return { databaseCode, ...(match ? { constraint: match[1] } : {}) };
}
