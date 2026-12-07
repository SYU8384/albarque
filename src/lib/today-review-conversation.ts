import type { ChatMessage } from "./types";
export type TodayReviewTarget = { kind: "update" | "proposal" | "email" | "original"; id: string };
export type TodayReviewConversation = { conversationId: string; message: ChatMessage; standalone: boolean; proposalId?: string };
export function parseTodayReviewTarget(value: unknown): TodayReviewTarget {
  const v = value as Partial<TodayReviewTarget> | null;
  if (!v || !["update", "proposal", "email", "original"].includes(v.kind ?? "") || typeof v.id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v.id)) throw new Error("TODAY_REVIEW_INVALID");
  return { kind: v.kind!, id: v.id.toLowerCase() };
}

/** Only a complete single-action revision may retire its predecessor automatically. */
export function canReplaceReviewedProposal(
  previous: import("./types").ReviewPacketSummary,
  next: import("./types").ReviewPacketSummary,
): boolean {
  return previous.id !== next.id && previous.status === "pending" && next.status === "pending" &&
    previous.mutations.length === 1 && next.mutations.length === 1 &&
    previous.mutations[0].kind === next.mutations[0].kind &&
    !(previous.knowledgeSuggestions ?? []).some(item => item.status === "suggested");
}

export type TodayEmailDraftSuggestion = {
  toEmails: string[];
  ccEmails: string[];
  subject: string;
  body: string;
  accountId?: string;
};

/** Use the field name when an older Manager note puts an address after “copying”. */
export function explicitCcWording(text: string) {
  return text.replace(/\bcopying\s+(?=(?:\[[^\]\r\n]+\]\(mailto:|<?[^<>\s@,]+@[^<>\s@,]+\.[^<>\s@,]+))/gi, "with a Cc to ");
}

export function suggestsWritingEmail(text: string) {
  return /\b(?:reply|respond|write back)\b|\b(?:send|write|draft|compose)\b.{0,65}\b(?:email|e-mail|reply|response)\b|\bemail\s+(?:your|them|the|an?|[\w.+-]+@)|返信|返事|メール.{0,25}(?:送|書|作成)|回复|回信|(?:发|写).{0,15}邮件/iu.test(text);
}
