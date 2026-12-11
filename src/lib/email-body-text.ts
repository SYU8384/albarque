const blockElementPattern =
  /<\/?(address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)[^>]*>/gi;

const entityMap: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: "\""
};

export function normalizeFullEmailBody(input: { textBody?: string | null; htmlBody?: string | null }) {
  const text = input.textBody?.trim();
  if (text) {
    return normalizePlainText(stripPlainTextEmailChrome(text));
  }

  const html = input.htmlBody?.trim();
  if (!html) {
    return "";
  }

  return htmlToPlainText(html);
}

function htmlToPlainText(html: string) {
  return normalizePlainText(
    decodeHtmlEntities(
      html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<!doctype[^>]*>/gi, "")
        .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
        .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
        .replace(/<meta\b[^>]*>/gi, "")
        .replace(/<link\b[^>]*>/gi, "")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, "")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, "")
        .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
        .replace(blockElementPattern, "\n")
        .replace(/<[^>]+>/g, " ")
    )
  );
}

function normalizePlainText(text: string) {
  return decodeHtmlEntities(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripPlainTextEmailChrome(text: string) {
  return text
    .replace(/<!doctype\s+html[^>]*>/gi, " ")
    .replace(/<head\b[\s\S]*?<\/head>/gi, " ")
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/?(html|body|table|tbody|tr|td|div|span|p|br|ul|ol|li)\b[^>]*>/gi, "\n");
}

function decodeHtmlEntities(value: string) {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const normalized = entity.toLowerCase();
    if (normalized.startsWith("#x")) {
      const codePoint = Number.parseInt(normalized.slice(2), 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    if (normalized.startsWith("#")) {
      const codePoint = Number.parseInt(normalized.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    return entityMap[normalized] ?? match;
  });
}
