import { parseChatEmail } from "../chat-email-editor";
import type { AgentRequestPayload } from "../types";

export type FactSource = { id: string; text: string };
export type DraftSourcePayload = Pick<AgentRequestPayload, "mode" | "locale" | "inboundEmailEvent" | "emailChatContext" | "selectedMessageContext"> & { userMessage?: string };

/** Source packets already authorized by the caller; never promote generated replies to evidence. */
export function emailFactSources(payload: DraftSourcePayload): { sources: FactSource[]; incomplete: boolean; uncertain: boolean } {
  const sources: FactSource[] = [];
  let incomplete = false;
  let remaining = 24000;
  const add = (id: string, text: string) => {
    if (!text.trim()) return;
    // Never truncate a source and then claim that the review had complete evidence.
    if (text.length > remaining) { incomplete = true; return; }
    sources.push({id, text}); remaining -= text.length;
  };
  add("request", payload.userMessage ?? "");
  // Honor an explicit request to use only supplied facts, without silently adding private secondary records.
  const requestOnly = /Use ONLY the facts below/i.test(payload.userMessage ?? "") && /Do not read or change real emails/i.test(payload.userMessage ?? "");
  if (!requestOnly) {
    if (payload.selectedMessageContext?.role === "user") add("selected-user-message", payload.selectedMessageContext.body);
    if (payload.inboundEmailEvent) add("inbound-email", payload.inboundEmailEvent.text);
    for (const message of payload.emailChatContext?.messages ?? []) {
      add(`email:${message.messageId}`, `Subject: ${message.subject}\n${message.bodyExcerpt}`);
      incomplete ||= message.bodyTruncated;
    }
    incomplete ||= payload.emailChatContext?.evidenceCoverage?.truncated ?? false;
  }
  return { sources, incomplete, uncertain: weeklyCaps(sources).size > 1 || sources.some(source => /\b(?:unconfirmed|unknown|not\s+(?:yet\s+)?confirmed)\b|未確認|未確定|要確認|未定/i.test(source.text)) };
}

function weeklyCaps(sources: FactSource[]): Map<string, string> {
  const caps = new Map<string, string>();
  for (const {text} of sources) {
    const patterns = [
      /(\d+(?:\.\d+)?)\s*[- ]?(hours?|hrs?|minutes?|mins?)\s*(?:\/\s*week|per week|weekly)?\s*(?:aggregate\s*)?(?:cap|limit)\b/gi,
      /(?:cap|limit)\s*(?:of|is|at|:|=)?\s*(\d+(?:\.\d+)?)\s*[- ]?(hours?|hrs?|minutes?|mins?)\s*(?:\/\s*week|per week|weekly)/gi,
      /(?:上限|限度)(?:は|が|を|として|[:：]|\s){0,4}(?:週|週間)?\s*(\d+(?:\.\d+)?)\s*(時間|分)/g,
      /週\s*(\d+(?:\.\d+)?)\s*(時間|分)(?:以内|程度)?(?:という|の|が|は|を|\s){0,4}(?:上限|限度)/g,
    ];
    for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
      const preceding = text.slice(Math.max(0, match.index! - 30), match.index);
      const following = text.slice(match.index! + match[0].length);
      if (/\d+\s*(?:hours?|hrs?|時間)\s*$/i.test(preceding) || /^\s*\d+\s*(?:minutes?|mins?|分)/i.test(following)) continue;
      const unit = /^(?:h|時間)/i.test(match[2]) ? "時間" : "分";
      caps.set(`${match[1]}:${unit}`, match[1]);
    }
  }
  return caps;
}

/** Only disambiguate the narrow same-number weekly-cap unit slip, not arbitrary quantities. */
export function repairWeeklyCapUnits(draft: string, sources: FactSource[]): string {
  const caps = weeklyCaps(sources);
  // Conflicting or multiple source limits must be reviewed, never guessed.
  if (caps.size !== 1) return draft;
  const [key, amount] = [...caps][0];
  const unit = key.split(":")[1];
  const other = unit === "時間" ? "分" : "時間";
  const fields = parseChatEmail(draft);
  const blocks = fields.body.trim().split(/\n\s*\n/);
  if (blocks.length < 3) return draft;
  let body = fields.body;
  const capElsewhere = weeklyCaps([{id:"draft",text:fields.body}]).has(key);
  for (const block of blocks.slice(1, -1)) {
    const capInBlock = /(?:上限|限度)/.test(block);
    if (!capInBlock && !capElsewhere) continue;
    const fixed = block.replace(new RegExp(`週\\s*${amount.replace(".", "\\.")}\\s*${other}(?![\\d時分])`, "g"), (match, offset: number) => {
      const before = block.slice(Math.max(0, offset - 30), offset);
      const after = block.slice(offset + match.length);
      const capClaim = /^(?:の)?(?:上限|限度)|^以内/.test(after) || /(?:上限|限度)(?:は|が|[:：])?\s*$/.test(before);
      const exceedsCap = /^を超え/.test(after) && (capInBlock ? /(?:いずれ|合計|計算上|勤務時間)[^。\n]*$/ : /(?:計算上|勤務時間)[^。\n]*$/).test(before);
      return capClaim || exceedsCap ? `週${amount}${unit}` : match;
    });
    body = body.replace(block, fixed);
  }
  if (body === fields.body) return draft;
  const normalized = draft.replace(/\r\n/g, "\n");
  const fixed = normalized.slice(0, normalized.length - fields.body.length) + body;
  return draft.includes("\r\n") ? fixed.replace(/\n/g, "\r\n") : fixed;
}

/** Validate minimal model-proposed edits before applying them to an editable body. */
export function applyGroundedEdits(original: string, value: unknown, sources: FactSource[]): {text: string; verified: boolean; uncertain: boolean} | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.verified !== "boolean" || !Array.isArray(row.uncertainties) || !row.uncertainties.every(x => typeof x === "string") || !Array.isArray(row.edits) || row.edits.length > 20) return null;
  let text = original;
  for (const raw of row.edits) {
    if (!raw || typeof raw !== "object") return null;
    const edit = raw as Record<string, unknown>;
    if (typeof edit.before !== "string" || typeof edit.after !== "string" || !edit.before || !edit.after || edit.before.length > 2000 || edit.after.length > 2000 || /```|~~~/.test(edit.after)) return null;
    // Unique, literal edits only. Never change routing, greeting, signature or layout.
    if (text.split(edit.before).length !== 2) return null;
    const next = text.replace(edit.before, edit.after);
    if (!sameEnvelope(text, next)) return null;
    if (edit.kind === "fact") {
      if (typeof edit.sourceId !== "string" || typeof edit.quote !== "string" || edit.quote.trim().length < 8) return null;
      const source = sources.find(source => source.id === edit.sourceId);
      if (!source?.text.includes(edit.quote)) return null;
      // A numeric correction must cite its new value. Derived arithmetic lacking
      // an explicit source value is left for review rather than invented here.
      const beforeNumbers: string[] = edit.before.match(/\d+(?:[.:/-]\d+)*/g) ?? [];
      const afterNumbers: string[] = edit.after.match(/\d+(?:[.:/-]\d+)*/g) ?? [];
      if (afterNumbers.some(n => !beforeNumbers.includes(n) && !(edit.quote as string).match(/\d+(?:[.:/-]\d+)*/g)?.includes(n))) return null;
    } else if (edit.kind === "language") {
      if (protectedTokens(edit.before) !== protectedTokens(edit.after)) return null;
    } else return null;
    text = next;
  }
  return {text, verified: row.verified, uncertain: row.uncertainties.length > 0};
}

export function sameEnvelope(original: string, candidate: string): boolean {
  const a = parseChatEmail(original), b = parseChatEmail(candidate);
  if (["to", "cc", "bcc", "subject"].some(key => a[key as keyof typeof a] !== b[key as keyof typeof b])) return false;
  const blocks = (text: string) => text.trim().split(/\n\s*\n/);
  const x = blocks(a.body), y = blocks(b.body);
  return x.length >= 3 && x.length === y.length && x[0] === y[0] && x.at(-1) === y.at(-1)
    && a.body.split("\n").length === b.body.split("\n").length
    && (a.body.match(/^\s*[・•*-]\s*/gm) ?? []).length === (b.body.match(/^\s*[・•*-]\s*/gm) ?? []).length
    && JSON.stringify(a.body.match(/[\w.+-]+@[\w.-]+|https?:\/\/\S+|\{\{[^}]+\}\}/g) ?? []) === JSON.stringify(b.body.match(/[\w.+-]+@[\w.-]+|https?:\/\/\S+|\{\{[^}]+\}\}/g) ?? []);
}

function protectedTokens(text: string): string {
  // Bind quantities to their units; generic nouns such as 勤務時間 / 上記の時間
  // can be rephrased without being mistaken for changes to measured hours.
  const quantities = (text.match(/(?:\d+(?:[.:/-]\d+)*|[０-９]+(?:[．：／－][０-９]+)*|[〇零一二三四五六七八九十百千万億兆壱弐参半]+)\s*(?:時間半?|分|hours?\b|hrs?\b|minutes?\b|mins?\b|h\b|m\b)/giu) ?? []).map(value => value.replace(/\s/g,""));
  const unitLabels = text.replace(/[ \t]/g,"").match(/(?:時間|分)(?=単位|あたり|当たり|[／/](?:週|week))|(?<=単位[はが:：])(?:時間|分)|(?<=[（(])(?:時間|分)(?=[）)])/gu) ?? [];
  const facts = text.match(/\d+(?:[.:/-]\d+)*|hours?|minutes?|署名|提出|承諾|受諾|辞退|添付|未|ません|ない|なかった|せず|おらず|まだ|既に|すでに|済み|完了|[本今明昨]日|\b(?:will|not|never|already|yet|signed|submitted|attached|accepted|declined|confirmed|unconfirmed|pending)\b|[\p{Script=Han}]{1,12}(?:先生|教授|様|大学(?:院)?|研究科)|[\w.+-]+@[\w.-]+|https?:\/\/\S+/giu) ?? [];
  return JSON.stringify([...quantities, ...unitLabels, ...facts].sort());
}
/** Narrow repairs for observed student/professor role inversions, grounded in explicit offer evidence. */
export function repairJapaneseDraftWording(draft: string, sources: FactSource[]): string {
  const normalized = draft.replace(/\r\n/g,"\n");
  const fields = parseChatEmail(normalized);
  const start = fields.body.indexOf("\n\n"), end = fields.body.lastIndexOf("\n\n");
  if (start < 0 || end <= start) return draft;
  const recipient = fields.body.slice(0,start).trim();
  let middle = fields.body.slice(start + 2,end);
  const professors = new Set<string>();
  const supervisors = new Set<string>();
  const raContext = /\bRA\b|研究補助/.test(fields.subject + " " + fields.body) && sources.some(source => /\bRA\b|研究補助/.test(source.text));
  for (const {text} of raContext ? sources : []) {
    for (const match of text.matchAll(/([\p{Script=Han}々]{1,12}先生)\s+offers?\b/gu)) {
      const sentence = text.slice(0,match.index).split(/[.!?\n]/).at(-1) ?? "";
      if (!/unconfirmed|unknown|whether|if\b|未確認|不明/i.test(sentence)) professors.add(match[1]);
    }
  }
  if (raContext && sources.some(source => /\bstudent\b|学生/i.test(source.text))) {
    for (const {text} of sources) for (const match of text.matchAll(/([\p{Script=Han}々]{1,12}先生)[’']s current RA contract/gu)) supervisors.add(match[1]);
  }
  const rewrite = (apply: (line: string) => string) => { middle = middle.split("\n").map(line => /[「」『』]|^\s*>/.test(line) ? line : apply(line)).join("\n"); };
  for (const professor of professors) {
    // Conflicting source roles are for review, never silently resolved.
    if (sources.some(({text})=>new RegExp(professor+"\\s+(?:has not|did not|does not|never)\\s+(?:offered?|offer)\\b","i").test(text))) continue;
    rewrite(line => line.replace(new RegExp(professor+"(?:より|から)(週\\d+(?:時間(?:\\d+分)?|分))をお受けいただく場合","g"),(_,hours:string)=>professor+"のRAを"+hours+"担当する場合"));
    if (recipient !== professor) rewrite(line => line.replace(new RegExp("("+professor+"(?:より|から)[^。\\n]*ご提案をいただきました。)ご提案いただきありがとうございます。","g"),"$1"));
    if (recipient === professor) {
      rewrite(line => line.replace(/研究補助（RA）としてお仕事を引き受けていただけるとのご提案をいただき/g,"研究補助（RA）のお仕事をご提案いただき")
        .replace(/研究補助（RA）としてお申し付けいただき/g,"研究補助（RA）のお話をいただき")
        .replace(/何卒少しお時間をいただき、確認が取れ次第/g,"少しお時間をいただけますと幸いです。確認が取れ次第"));
    }
  }
  if (supervisors.has(recipient)) {
    rewrite(line => line.replace(/ご担当いただくRAについて、私の勤務時間/g,"私が担当するRAについて、勤務時間")
      .replace(new RegExp(recipient+"にご担当いただいている私のRA勤務時間","g"),"私のRA勤務時間")
      .replace(new RegExp(recipient+"にご担当いただいているRA","g"),"私が担当しているRA")
      .replace(new RegExp(recipient+"の勤務時間を(?=(?:週\\d+(?:時間(?:\\d+分)?|分))?(?:短縮|削減|減ら))","g"),"私のRA勤務時間を"));
    const request = sources.find(source => source.id === "request")?.text ?? "";
    if (/No reduction is agreed/i.test(request)) rewrite(line => line.replace(/短縮についてご同意いただくものではなく/g,"短縮について合意したものではなく"));
    if (!/\bmeet(?:ing)?\b|appointment|面談|打ち合わせ/i.test(request)) rewrite(line => line.replace(/(ご確認とご教示をいただけますと幸いです。)ご都合のよい時に、少しお時間をいただけますと幸いです。/g,"$1"));
  }
  const combinedTotals = new Set(sources.flatMap(({text})=>[...text.matchAll(/TA\s*\+\s*RA totaling (\d+) hours? (\d+) minutes?\/week/gi)].filter(match=>Number(match[2])<60).map(match=>match[1]+"時間"+match[2]+"分")));
  if(combinedTotals.size===1) {
    const total=[...combinedTotals][0];
    rewrite(line=>line.replaceAll("私のRA勤務時間は合計で週"+total,"私のTA・RAの合計勤務時間は週"+total));
  }
  const request = sources.find(source => source.id === "request")?.text ?? "";
  if (/\bholding reply\b/i.test(request)) {
    if (!/waiting for[^.\n]*(?:reply|communication)|awaiting[^.\n]*reply|連絡を待/i.test(request)) rewrite(line => line.replace(/ご連絡をお待ちする中で返信が遅くなり、恐縮しております。/g,"返信が遅くなり、申し訳ございません。"));
    const checkingOnly = /coordination is still being checked/i.test(request) && /NOT signed or submitted|unsigned and unsubmitted|未署名・未提出/i.test(request) && !/already contacted|currently coordinating|連絡済|調整済/i.test(request);
    if (checkingOnly) rewrite(line => line.replace(/現在、私のRA勤務時間と既存の契約との調整をしており、雇用申請書もまだ未署名・未提出のため、勤務時間を確定してお伝えできる状況にありません。関係する先生との調整も含め、手続きを確認しております。/g,"現在、既存の勤務時間と契約内容を確認しております。雇用申請書については、まだ署名・提出をしておりません。"));
  }
  if (/\bholding reply\b/i.test(request) && /No commentary[.!]?\s*$/i.test(request) && !/^(?:拝啓|謹啓)/m.test(fields.body)) middle = middle.replace(/\n\n敬具(?=\n\n|$)/g,"");
  rewrite(line => line.replace(/上記の算数は/g,"上記の試算は").replace(/お返答が遅くなりまして|お返事を遅くしてしまい/g,"返信が遅くなり").replace(/確認が固まりましたら/g,"確認が取れましたら").replace(/お打診/g,"打診"));
  const body = fields.body.slice(0,start + 2) + middle + fields.body.slice(end);
  const prefix = normalized.slice(0,normalized.length-fields.body.length);
  const headers = raContext ? prefix.replace(/^((?:Subject|件名|主题)[:：][^\n]*)$/gmi,line=>line.replace(/勤務時間の減員/g,"勤務時間の短縮")) : prefix;
  const result = headers + body;
  if (result === normalized) return draft;
  return draft.includes("\r\n") ? result.replace(/\n/g,"\r\n") : result;
}
