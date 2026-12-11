import juice from "juice";
import sanitizeHtml from "sanitize-html";

export type SanitizedEmailHtml = {
  html: string;
  hasBlockedRemoteImages: boolean;
  blockedRemoteImageCount: number;
};

type SanitizeEmailHtmlOptions = {
  allowRemoteImages?: boolean;
  proxyRemoteImages?: boolean;
  inlineImageUrls?: Readonly<Record<string, string>>;
  forwardInlineImageContentIds?: Readonly<Record<string, string>>;
};

// Match the complete dimension, not the first digit of 119px or 100%.
const trackingPixelPattern = /\s(?:width|height)\s*=\s*(?:"\s*1(?:px)?\s*"|'\s*1(?:px)?\s*'|1(?:px)?(?=\s|\/?>))/i;
function isHiddenOrTrackingImage(tag: string): boolean {
  if (trackingPixelPattern.test(tag)) return true;
  const style = tag.match(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  return (style?.[1] ?? style?.[2] ?? "").split(";").some(declaration => {
    const colon = declaration.indexOf(":");
    if (colon < 0) return false;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/\s*!important\s*$/i, "").trim().toLowerCase();
    return ((property === "width" || property === "height") && /^1(?:px)?$/.test(value))
      || (property === "display" && value === "none")
      || (property === "visibility" && value === "hidden")
      || (property === "opacity" && /^0(?:\.0+)?$/.test(value));
  });
}
const EMAIL_HTML_CLASSES = [
  "gmail_quote", "gmail_attr", "gmail_signature", "gmail_extra", "yahoo_quoted",
  "moz-cite-prefix", "moz-email-headers-table", "moz-signature",
  "albarque-forwarded-email", "om-email-blocked-image", "om-email-inline-image-unavailable",
];
const inlineCidSrcPattern = /\bsrc\s*=\s*("cid:([^"]*)"|'cid:([^']*)'|cid:([^\s>]+))/i;

/**
 * Curated allowlist of CSS properties safe for email display.
 * Mirrors what Outlook / Gmail allow. Blocks position, expression(),
 * -moz-binding, and other XSS vectors.
 */
const SAFE_CSS_PROPERTIES = new Set([
  // Layout
  "width", "max-width", "min-width",
  "height", "max-height", "min-height",
  "display", "vertical-align", "text-align", "float", "clear",
  // Box model
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border", "border-top", "border-right", "border-bottom", "border-left",
  "border-width", "border-style", "border-color",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-radius", "border-top-left-radius", "border-top-right-radius",
  "border-bottom-left-radius", "border-bottom-right-radius",
  "box-sizing",
  // Typography
  "font", "font-family", "font-size", "font-weight", "font-style",
  "line-height", "letter-spacing", "text-decoration", "text-transform",
  "text-indent", "word-spacing", "white-space", "word-break", "overflow-wrap", "overflow", "text-overflow",
  // Color / background
  "color", "background", "background-color",
  "background-image", "background-position", "background-repeat", "background-size",
  "opacity",
  // Table
  "table-layout", "border-collapse", "border-spacing", "empty-cells",
  // List
  "list-style", "list-style-type", "list-style-position",
  // Direction
  "direction", "unicode-bidi",
]);

/**
 * Patterns that indicate dangerous CSS values — these are blocked
 * regardless of which property they appear on.
 */
const DANGEROUS_CSS_VALUE = /expression\s*\(|(?:^|[^-])url\s*\(|-moz-binding|behavior\s*:/i;

/**
 * Sanitize a single CSS style string, keeping only safe properties and values.
 */
function sanitizeCssStyle(style: string): string {
  const declarations = style.split(";");
  const safe: string[] = [];
  for (const decl of declarations) {
    const colonIndex = decl.indexOf(":");
    if (colonIndex < 0) continue;
    const property = decl.slice(0, colonIndex).trim().toLowerCase();
    // Message markup has no authority to override the application's responsive
    // containment rules. In particular, newsletter templates frequently use
    // fixed desktop widths with !important; retain the safe declaration but let
    // the compact reader reflow it on a phone.
    const value = decl.slice(colonIndex + 1).replace(/\s*!important\s*$/i, "").trim();
    if (!property || !value) continue;
    if (!SAFE_CSS_PROPERTIES.has(property)) continue;
    if (DANGEROUS_CSS_VALUE.test(value) || /\\|(?:image-set|cross-fade|image)\s*\(/i.test(value)) continue;
    // Block url() in background-image for remote-image tracking prevention,
    // but allow CSS gradients
    if (property === "background-image" && /url\s*\(/i.test(value)) continue;
    if (property === "background" && /url\s*\(/i.test(value)) continue;
    safe.push(`${property}: ${value}`);
  }
  return safe.join("; ");
}

function normalizeInlineContentId(value: string): string | undefined {
  const normalized = value.trim().replace(/^<|>$/g, "").toLowerCase();
  return normalized || undefined;
}

function resolveInlineImageSources(
  html: string,
  inlineImageUrls: Readonly<Record<string, string>> | undefined,
  forwardInlineImageContentIds: Readonly<Record<string, string>> | undefined
): string {
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const match = tag.match(inlineCidSrcPattern);
    if (!match) return tag;
    const contentId = normalizeInlineContentId(match[2] ?? match[3] ?? match[4] ?? "");
    const url = contentId ? inlineImageUrls?.[contentId] : undefined;
    if (url) return tag.replace(inlineCidSrcPattern, `src="${url.replace(/"/g, "%22")}"`);
    const forwardContentId = contentId ? forwardInlineImageContentIds?.[contentId] : undefined;
    if (forwardContentId) return tag.replace(inlineCidSrcPattern, `src="cid:${forwardContentId.replace(/"/g, "")}"`);
    return '<span class="om-email-inline-image-unavailable">[inline image unavailable]</span>';
  });
}

export function sanitizeEmailHtmlBody(html: string, options: SanitizeEmailHtmlOptions = {}): SanitizedEmailHtml {
  const stripped = stripEmailHtmlChrome(html);
  if (!stripped.trim()) {
    return { html: "", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 };
  }

  // Step 1: Inline embedded <style> blocks onto elements using juice,
  // then strip the <style> blocks themselves (juice leaves them in).
  let inlined: string;
  try {
    inlined = juice(stripped, {
      removeStyleTags: true,
      preserveMediaQueries: false,
      preserveFontFaces: false,
      preserveKeyFrames: false,
      preservePseudos: false,
      applyStyleTags: true,
      insertPreservedExtraCss: false,
    });
  } catch {
    // If juice fails (e.g. on malformed HTML), fall back to stripping <style> blocks.
    inlined = stripped.replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, "");
  }

  // Step 2: Apply remote image policy.
  let blockedRemoteImageCount = 0;
  const withInlineImageSources = resolveInlineImageSources(
    // Preserve safe document-level formatting on a scoped element. Keeping an
    // actual body/html element would discard its styles during sanitization.
    inlined.replace(/<(\/?)(?:html|body)\b([^>]*)>/gi, "<$1div$2>"),
    options.inlineImageUrls,
    options.forwardInlineImageContentIds
  );
  const withImagePolicy = withInlineImageSources.replace(/<img\b[^>]*>/gi, (tag) => {
    if (isHiddenOrTrackingImage(tag)) {
      return "";
    }
    return tag;
  });

  // Step 3: Sanitize HTML, preserving safe inline styles and table layout attributes.
  const htmlBody = sanitizeHtml(withImagePolicy, {
    allowedTags: [
      "a",
      "abbr",
      "b",
      "blockquote",
      "br",
      "caption",
      "center",
      "code",
      "dd",
      "del",
      "div",
      "dl",
      "dt",
      "em",
      "figcaption",
      "figure",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "i",
      "img",
      "li",
      "ol",
      "p",
      "pre",
      "small",
      "span",
      "strong",
      "sub",
      "sup",
      "table",
      "tbody",
      "td",
      "tfoot",
      "th",
      "thead",
      "tr",
      "u",
      "ul"
    ],
    allowedAttributes: {
      a: ["href", "name", "target", "rel", "title"],
      img: ["src", "alt", "title", "width", "height"],
      table: ["role", "width", "height", "align", "bgcolor", "cellpadding", "cellspacing", "border"],
      td: ["colspan", "rowspan", "width", "height", "align", "valign", "bgcolor"],
      th: ["colspan", "rowspan", "scope", "width", "height", "align", "valign", "bgcolor"],
      tr: ["align", "valign", "bgcolor"],
      "*": ["class", "style"]
    },
    // A sender's class names could match the app's own styles, so only the markers that mail
    // clients use for quoted history (and this app's own placeholders) are kept.
    allowedClasses: { "*": EMAIL_HTML_CLASSES },
    allowedStyles: {
      "*": Object.fromEntries(
        [...SAFE_CSS_PROPERTIES].map((prop) => [prop, [/.*/]])
      ) as Record<string, RegExp[]>
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: {
      img: options.allowRemoteImages === false
        ? options.forwardInlineImageContentIds ? ["data", "cid"] : ["data"]
        : options.forwardInlineImageContentIds ? ["http", "https", "data", "cid"] : ["http", "https", "data"]
    },
    transformTags: {
      img: (tagName, attribs) => {
        // Attribute parsing decodes entities first, so // and encoded schemes
        // cannot bypass the same final policy used for ordinary HTTPS images.
        const src = attribs.src ?? "";
        const inline = src.startsWith("data:image/")
          || Object.values(options.inlineImageUrls ?? {}).includes(src)
          || (options.forwardInlineImageContentIds && Object.values(options.forwardInlineImageContentIds).some(id => src === `cid:${id}`));
        if (options.proxyRemoteImages && options.allowRemoteImages !== false && src && !inline && /^https:\/\//i.test(src)) {
          return {tagName, attribs: {...attribs, src: "/api/email/remote-image?url=" + encodeURIComponent(src)}};
        }
        if ((options.allowRemoteImages === false || options.proxyRemoteImages) && src && !inline) {
          blockedRemoteImageCount++;
          return { tagName: "span", attribs: { class: "om-email-blocked-image" }, text: "[image blocked]" };
        }
        return { tagName, attribs };
      },
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer", target: "_blank" })
    }
  }).trim();

  // Step 4: Post-sanitize — scrub any dangerous CSS values that slipped through
  // (sanitize-html's allowedStyles checks property names but we also need value checks).
  const safeHtml = htmlBody.replace(/\bstyle\s*=\s*"([^"]*)"/gi, (_match, css: string) => {
    const cleaned = sanitizeCssStyle(css);
    return cleaned ? `style="${cleaned}"` : "";
  });

  return {
    html: safeHtml,
    hasBlockedRemoteImages: blockedRemoteImageCount > 0,
    blockedRemoteImageCount
  };
}

function stripEmailHtmlChrome(html: string) {
  return html
    .replace(/<!doctype[^>]*>/gi, "")
    // Keep embedded styles until juice has applied them. They are removed below.
    .replace(/<\/?head\b[^>]*>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
    .replace(/<meta\b[^>]*>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}
