import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { normalizeFullEmailBody } from "@/lib/email-body-text";

/**
 * Reads a public web page for the desktop app (Phase 4f-iii). The hosted
 * service did this in its research gateway; here the app server does it.
 *
 * The safety checks are the gateway's: public http(s) addresses only, checked
 * again after every redirect, and every address a host name resolves to is
 * checked when the connection is made, so a name can't be pointed at this
 * computer or the local network between the check and the request. Pages are
 * read as text, with a size limit, and never run.
 */
export class WebFetchError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = "WebFetchError";
  }
}

export type FetchedPage = { url: string; title: string; text: string; truncated: boolean; contentType: string; status: number };

const MAX_REDIRECTS = 5;
const MAX_BYTES = 3_000_000;
const TEXT_TYPES = /^(text\/(html|plain|markdown|xml)|application\/(xhtml\+xml|xml|json|ld\+json|rss\+xml|atom\+xml))$/i;

function ipv4Parts(address: string) {
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : null;
}

/** True for loopback, private, link-local, shared, reserved and multicast addresses. */
export function isNonPublicAddress(address: string): boolean {
  const kind = net.isIP(address);
  if (kind === 4) {
    const [a, b, c] = ipv4Parts(address)!;
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113);
  }
  if (kind === 6) {
    const lower = address.toLowerCase();
    const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^::(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isNonPublicAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(lower)) return true;
    return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("ff")
      || lower.startsWith("64:ff9b:") || lower.startsWith("2001:db8:") || lower.startsWith("2002:");
  }
  return true;
}

/** Address syntax check, before any request: public http(s), no credentials, no local names. */
export function isFetchableUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !net.isIP(host)) return false;
  if (net.isIP(host)) return !isNonPublicAddress(host);
  return true;
}

/** How names are resolved and which addresses count as public. Tests replace it. */
export type Resolver = { resolve(hostname: string): Promise<LookupAddress[]>; isPublic(address: string): boolean };
const systemResolver: Resolver = {
  resolve: (hostname) => new Promise((resolve, reject) => dnsLookup(hostname, { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses))),
  isPublic: (address) => !isNonPublicAddress(address),
};

/** A connection lookup that refuses a name if any of its addresses is not public. */
function guardedLookup(resolver: Resolver) {
  return (hostname: string, options: object, callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
    resolver.resolve(hostname).then((addresses) => {
      if (!addresses.length || addresses.some((entry) => !resolver.isPublic(entry.address))) {
        return callback(Object.assign(new Error("WEB_FETCH_ADDRESS_NOT_PUBLIC"), { code: "EADDRNOTPUBLIC" }), "", 4);
      }
      if ((options as { all?: boolean }).all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    }, (error: NodeJS.ErrnoException) => callback(error, "", 4));
  };
}

type RawResponse = { status: number; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean };

function request(url: URL, signal: AbortSignal, resolver: Resolver): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const req = transport.request(url, {
      method: "GET",
      // A fresh connection every time, so each one passes the address check.
      // A pooled socket would skip the lookup.
      agent: false,
      lookup: guardedLookup(resolver) as never,
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; Albarque desktop)",
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1",
        "accept-encoding": "gzip, deflate, br",
        "accept-language": "en,*;q=0.5",
      },
      signal,
    }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.resume();
        return resolve({ status, headers: response.headers, body: Buffer.alloc(0), truncated: false });
      }
      const encoding = String(response.headers["content-encoding"] ?? "").toLowerCase();
      let stream: Readable = response;
      if (encoding === "gzip" || encoding === "x-gzip") stream = response.pipe(zlib.createGunzip());
      else if (encoding === "deflate") stream = response.pipe(zlib.createInflate());
      else if (encoding === "br") stream = response.pipe(zlib.createBrotliDecompress());
      const chunks: Buffer[] = [];
      let size = 0, truncated = false;
      stream.on("data", (chunk: Buffer) => {
        if (truncated) return;
        size += chunk.length;
        if (size > MAX_BYTES) {
          truncated = true;
          chunks.push(chunk.subarray(0, chunk.length - (size - MAX_BYTES)));
          response.destroy();
          resolve({ status, headers: response.headers, body: Buffer.concat(chunks), truncated });
          return;
        }
        chunks.push(chunk);
      });
      stream.on("end", () => resolve({ status, headers: response.headers, body: Buffer.concat(chunks), truncated }));
      stream.on("error", (error) => { if (!truncated) reject(error); });
    });
    req.on("error", reject);
    req.end();
  });
}

function decode(body: Buffer, contentType: string) {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try { return new TextDecoder(charset).decode(body); } catch { return new TextDecoder("utf-8").decode(body); }
}

function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith("#")) return String.fromCodePoint(Number(lower.slice(1)));
    return ({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " } as Record<string, string>)[lower] ?? match;
  });
}

/** Page text without scripts, styles, navigation or embedded media. */
export function pageText(html: string) {
  const title = decodeEntities(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<(svg|nav|iframe|template|canvas|video|audio|object|button|select)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(img|input|source|track|embed)\b[^>]*>/gi, " ");
  return { title, text: normalizeFullEmailBody({ htmlBody: body }) };
}

/**
 * Reads one page. `allow` is an extra rule for every address on the way,
 * such as the update-links policy.
 */
export async function fetchPublicPage(input: { url: string; maxChars: number; signal: AbortSignal; allow?: (url: string) => boolean; resolver?: Resolver }): Promise<FetchedPage> {
  const resolver = input.resolver ?? systemResolver;
  let current = input.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isFetchableUrl(current) || (input.allow && !input.allow(current))) throw new WebFetchError("The page address is not a public web address.", false);
    let response: RawResponse;
    try {
      response = await request(new URL(current), input.signal, resolver);
    } catch (error) {
      if (input.signal.aborted) throw new WebFetchError("Reading the page was cancelled or timed out.", true);
      if ((error as { code?: string }).code === "EADDRNOTPUBLIC") throw new WebFetchError("The page address is not a public web address.", false);
      throw new WebFetchError("The page could not be reached.", true);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location) throw new WebFetchError(`The page redirected with HTTP ${response.status} and no address.`, false);
      current = new URL(location, current).toString();
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new WebFetchError(`The page answered HTTP ${response.status}.`, response.status === 408 || response.status === 429 || response.status >= 500);
    }
    const contentType = String(response.headers["content-type"] ?? "text/html").split(";")[0].trim().toLowerCase();
    if (!TEXT_TYPES.test(contentType)) throw new WebFetchError(`The page is ${contentType}, not text.`, false);
    const raw = decode(response.body, String(response.headers["content-type"] ?? ""));
    const { title, text } = /html|xml/.test(contentType) && /<[a-z!]/i.test(raw) ? pageText(raw) : { title: "", text: raw.trim() };
    return {
      url: current,
      title,
      text: text.slice(0, input.maxChars),
      truncated: response.truncated || text.length > input.maxChars,
      contentType,
      status: response.status,
    };
  }
  throw new WebFetchError("The page redirected too many times.", false);
}
