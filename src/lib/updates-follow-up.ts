export type UpdateFollowUp = {
  reason: "request" | "delivery_failure" | "material_error" | "deadline";
  quote: string;
  actionBy?: string;
};

export const updateFollowUpGuidance = `When the user has already replied or sent the requested file, give the recipient time to respond. Silence, an unconfirmed receipt, and a deadline that has already passed do not by themselves justify another email. Suggest contacting them again only for a new explicit request, a delivery failure, a concrete material mistake that needs correction, or an evidenced future deadline within 24 hours that requires a response before then. For any recommendation to contact someone again, return followUp:{reason:"request|delivery_failure|material_error|deadline",quote:"exact cited passage establishing that reason"}; for a deadline also include actionBy with its evidenced future timestamp and offset. For a useful action unrelated to contacting the recipient again, set nextStepKind to "other". An initial reply to a new incoming request can be appropriate. Otherwise leave nextStep empty and replyAppropriate false. Never put outreach advice in summary or significance. For a follow-up update, write only the new fact and at most one sentence for an actual next step. Use the established manager voice. Skip a routine sent confirmation that adds nothing useful.`;

export function supportedUpdateFollowUp(value: UpdateFollowUp | undefined, quotes: string[], now = Date.now()) {
  if (!value || !["request", "delivery_failure", "material_error", "deadline"].includes(value.reason)) return false;
  if (typeof value.quote !== "string" || value.quote.trim().length < 8 || !quotes.some(quote => quote.includes(value.quote))) return false;
  if (value.reason !== "deadline") return true;
  if (!/\d/.test(value.quote) || !/deadline|by |before|due|must|期限|締切|まで|截止|之前/i.test(value.quote)) return false;
  const at = typeof value.actionBy === "string" ? Date.parse(value.actionBy) : NaN;
  return at > now && at <= now + 24 * 60 * 60 * 1000;
}

export function followUpQuotes(
  followUp: UpdateFollowUp | undefined,
  evidence: Array<{quote: string; direction?: string; at?: string}>,
  sentAt: number,
) {
  return evidence.filter(entry => entry.direction !== "outgoing" &&
    (!(followUp?.reason === "request" || followUp?.reason === "delivery_failure") ||
      sentAt === -Infinity || Date.parse(entry.at ?? "") > sentAt))
    .map(entry => entry.quote);
}

export function gateUpdateFollowUp<T extends {
  nextStep?: string;
  nextStepKind?: "other";
  followUp?: UpdateFollowUp;
  replyAppropriate?: boolean;
}>(assessment: T, afterSend: boolean, quotes: string[], now = Date.now()): T {
  const supported = supportedUpdateFollowUp(assessment.followUp, quotes, now);
  if (supported || (!assessment.followUp && !afterSend)) return assessment;
  const keepOtherAction = assessment.nextStepKind === "other" && !assessment.followUp && !assessment.replyAppropriate;
  return { ...assessment, followUp: undefined, ...(assessment.replyAppropriate === undefined ? {} : { replyAppropriate: false }),
    nextStep: keepOtherAction ? assessment.nextStep : "" };
}
