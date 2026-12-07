import { localizedCopy } from "@/lib/preferences";
import { parseChatEmail } from "./chat-email-editor";
import type { AgentResponsePayload } from "./types";

/** Recover presentation only. Never repair or infer action-bearing JSON fields. */
export function recoverReadOnlyEmailOutput(content: string, locale?: string): AgentResponsePayload | undefined {
  if (content.length > 64000) return;
  const text = content.trim().replace(/^```json\s*\n([\s\S]*)\n```$/i, "$1");
  // Deliberately support only the observed envelope: reply first, empty citations/actions,
  // and an optional strictly encoded title. Unknown fields and writes fail closed.
  const match = text.match(/^\{\s*"reply"\s*:\s*"([\s\S]*)",\s*"citations"\s*:\s*\[\s*\],\s*"proposedMutations"\s*:\s*\[\s*\](?:,\s*"conversationTitle"\s*:\s*("(?:[^"\\\r\n]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"))?\s*\}$/);
  if (!match) return;
  const decoded = decodeReply(match[1]);
  if (decoded === undefined) return;
  const drafts: string[] = [];
  let marker: string | undefined;
  let lines: string[] = [];
  for (const line of decoded.split("\n")) {
    if (marker) {
      if (line.trim() === marker) {
        const draft = lines.join("\n");
        const fields = parseChatEmail(draft);
        if (!fields.subject.trim() || fields.body.trim().length < 60 || fields.body.split(/\n\s*\n/).length < 3) return;
        drafts.push("```email\n" + draft + "\n```"); marker = undefined; lines = [];
      } else {
        if (/^\s*(?:`{3,}|~{3,})/.test(line)) return;
        lines.push(line);
      }
    } else {
      const start = line.match(/^(`{3,}|~{3,})(?:email|email-draft)\s*$/i);
      if (start) marker = start[1];
      else if (/^\s*(?:`{3,}|~{3,})/.test(line) || /^\s*[{},]?\s*"[A-Za-z][A-Za-z0-9_]*"\s*:/.test(line)) return;
    }
  }
  if (marker || !drafts.length || drafts.length > 4) return;
  let title: string | undefined;
  try { title = match[2] ? JSON.parse(match[2]) as string : undefined; } catch { return; }
  if (title && /[\u0000-\u001f]/.test(title)) return;
  return {
    reply: drafts.join("\n\n") + "\n\n" + formatRecoveryNotice(locale),
    citations: [], proposedMutations: [], memoryWrites: [],
    ...(title ? {conversationTitle: title.replace(/\s+/g, " ").trim().slice(0,72)} : {}),
    runtimeMetadata: {formatRecovered: true}, emailDraftReview: {needsReview: true},
  };
}

// Decode known JSON escapes while preserving observed literal quotes/newlines.
// Unknown escapes and other control characters are rejected, never guessed.
function decodeReply(body: string): string | undefined {
  let value = "";
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char !== "\\") { value += char; continue; }
    const escaped = body[++index];
    if (escaped === "u") {
      const code = body.slice(index + 1, index + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(code)) return;
      value += String.fromCharCode(parseInt(code,16)); index += 4;
    } else {
      const escapes: Record<string,string> = {'"':'"',"\\":"\\","/":"/",b:"\b",f:"\f",n:"\n",r:"\r",t:"\t"};
      if (!Object.hasOwn(escapes,escaped)) return;
      value += escapes[escaped];
    }
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|[\uD800-\uDFFF]/u.test(value)) return;
  return value.replace(/\r\n/g,"\n");
}

export function formatRecoveryNotice(locale?: string): string {
  return localizedCopy(locale, "Draft formatting was recovered. Review before sending.", "已恢复草稿格式，请在发送前审核。", "下書きの書式を復元しました。送信前にご確認ください。");
}
