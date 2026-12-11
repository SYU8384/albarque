export type EmailCardPreview = {
  preview: string;
  flags: string[];
  unicodeBoundaryAdjusted?: boolean;
};

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

export function stripEmailHtml(html: string) {
  return html
    .replace(/<!doctype[^>]*>/gi, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<title[\s\S]*?<\/title>/gi, " ")
    .replace(/<meta[^>]*>/gi, " ")
    .replace(/<link[^>]*>/gi, " ")
    .replace(/<style[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<script[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

export function buildEmailCardPreview(input: {
  subject?: string | null;
  textBody?: string | null;
  htmlBody?: string | null;
  maxLength?: number;
}): EmailCardPreview {
  const flags = new Set<string>();
  const rawBody = [input.textBody ?? "", stripEmailHtml(input.htmlBody ?? "")].join(" ");
  const source = rawBody.trim() || input.subject?.trim() || "Routed email";

  const cleaned = source
    .replace(/<!doctype\s+html[^>]*>/gi, " ")
    .replace(/<head\b[\s\S]*?<\/head>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<\/?(html|body|table|tbody|tr|td|div|span)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(URL_PATTERN, (url) => {
      flags.add(isLikelyTrackingUrl(url) ? "tracking_links_hidden" : "links_hidden");
      return "[link hidden]";
    })
    .replace(/\[[^\]]{120,}\]/g, "[long content hidden]")
    .replace(/\s+/g, " ")
    .trim();

  const maxLength = input.maxLength ?? 360;
  const prefix = cleaned.slice(0, Math.max(0, maxLength - 1));
  // A UTF-16 slice can end between an emoji's surrogate pair. Never emit that
  // unmatched high surrogate: PostgREST rejects it when parsing the insert JSON.
  const safePrefix = prefix.replace(/[\uD800-\uDBFF]$/, "");
  const truncated = cleaned.length > maxLength;
  const preview = truncated ? `${safePrefix.trimEnd()}…` : cleaned;

  return {
    preview: preview || input.subject?.trim() || "Routed email",
    flags: Array.from(flags),
    ...(truncated && prefix !== safePrefix ? { unicodeBoundaryAdjusted: true } : {})
  };
}

function isLikelyTrackingUrl(url: string) {
  return /(?:exponea|utm_|click|track|tracking|redirect|pixel|analytics)/i.test(url);
}
