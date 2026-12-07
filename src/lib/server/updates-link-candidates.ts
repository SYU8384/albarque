import sanitizeHtml from "sanitize-html";
import { createHash } from "node:crypto";
import { updateLinkUrl } from "@/lib/updates-related-links";

export type UpdateLinkSource = {
  type: string; id: string; version: string; title: string; text: string; html?: string; sender?: string;
};
export type UpdateLinkCandidate = {
  id: string; url: string; title: string;
  sourceType: string; sourceId: string; sourceVersion: string;
  kind: "source" | "web"; text?: string; discoveredUrl?: string;
};
function decode(text: string) {
  return text.replace(/&(?:amp|quot|apos|lt|gt|#39|#x[0-9a-f]+|#\d+);/gi, entity => {
    const named: Record<string,string> = {"&amp;":"&","&quot;":'"',"&apos;":"'","&#39;":"'","&lt;":"<","&gt;":">"};
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const n = entity.startsWith("&#x") ? parseInt(entity.slice(3),16) : parseInt(entity.slice(2),10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });
}
export function extractUpdateLinkCandidates(sources: UpdateLinkSource[]): UpdateLinkCandidate[] {
  const result: UpdateLinkCandidate[] = [], seen = new Set<string>();
  for (const source of sources.slice(0, 10)) {
    const add = (value: string, title: string) => {
      const url = updateLinkUrl(decode(value));
      if (!url || seen.has(url) || result.length >= 24 || /unsubscribe|opt.?out|配信停止|退订|広告|promotion/i.test(title)) return;
      seen.add(url);
      result.push({id:"source-"+createHash("sha256").update(JSON.stringify([source.type,source.id,source.version,url])).digest("hex").slice(0,20),url,title:decode(title).replace(/\s+/g," ").trim().slice(0,160) || new URL(url).hostname,sourceType:source.type,sourceId:source.id,sourceVersion:source.version,kind:"source"});
    };
    // Sanitizer parses HTML first; only real anchor hrefs become candidates, never scripts/images.
    const anchors = sanitizeHtml((source.html ?? "").slice(0,500000), {allowedTags:["a"],allowedAttributes:{a:["href"]},allowedSchemes:["http","https"],nonTextTags:["script","style","textarea","noscript"]});
    for (const match of anchors.matchAll(/<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) add(match[1],sanitizeHtml(match[2],{allowedTags:[],allowedAttributes:{}}));
    for (const match of source.text.slice(0,100000).matchAll(/https?:\/\/[^\s<>"']+/gi)) add(match[0].replace(/[.,;。）、)]+$/u,""),source.title);
  }
  return result;
}

/** Queries contain a source-established public host and a fixed topic, never model-authored/private text. */
export function updateLinkAuthorities(sources: UpdateLinkSource[], candidates: UpdateLinkCandidate[]) {
  const hosts = new Map<string,UpdateLinkSource>();
  for (const candidate of candidates) {
    const source = sources.find(s => s.type===candidate.sourceType && s.id===candidate.sourceId);
    if (source) hosts.set(new URL(candidate.url).hostname.replace(/^www\./,""),source);
  }
  for (const source of sources) {
    const host = source.sender?.match(/@([a-z0-9.-]+\.[a-z]{2,})(?:>|\s|$)/i)?.[1].toLowerCase();
    if (host && updateLinkUrl("https://"+host) && !/(?:^|\.)(?:gmail\.com|outlook\.com|hotmail\.com|yahoo\.[a-z.]+|icloud\.com|qq\.com|163\.com|mailchimp\.com|sendgrid\.net|amazonses\.com)$/i.test(host)) hosts.set(host.replace(/^www\./,""),source);
  }
  return [...hosts].slice(0,12).map(([host,source],i) => ({id:"authority-"+i,host,sourceType:source.type,sourceId:source.id,sourceVersion:source.version}));
}
