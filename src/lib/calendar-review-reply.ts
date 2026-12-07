import { resolveManagerVoice } from "./manager-voice";
import { localizedCopy } from "./preferences";
import type { AgentVoicePreset } from "./types";

export const calendarReviewFallbackMs = 60 * 60 * 1000;

const prompts = {
  strict_professional: [
    "Would you like me to add this event to your calendar?",
    "是否需要我将此日程添加到您的日历？",
    "こちらの予定をカレンダーに追加しましょうか？",
  ],
  warm_friend: [
    "I found this in your email. Want me to pop it on your calendar?",
    "我在邮件里看到这个安排，要我帮你加到日历里吗？",
    "メールにこの予定があったよ。カレンダーに入れておこうか？",
  ],
  creative_partner: [
    "Shall we put this on your calendar?",
    "我们把这个安排加到日历里怎么样？",
    "この予定、カレンダーに入れておきましょうか？",
  ],
  sharp_manager: [
    "Add this to your calendar? I found it in your email.",
    "要加到日历吗？这是邮件里的安排。",
    "カレンダーに追加しますか？メールにあった予定です。",
  ],
  calm_operator: [
    "I saw this in your email. Would you like me to add it to your calendar?",
    "我在邮件里看到了这个安排。要加到日历里吗？",
    "メールでこの予定を見かけました。カレンダーに追加しますか？",
  ],
} satisfies Record<AgentVoicePreset, [string, string, string]>;

export function calendarReviewPrompt(locale: string, preset: unknown) {
  return localizedCopy(locale, ...prompts[resolveManagerVoice(preset)]);
}

type Reply = { action: "accept" | "placeholder" | "skip" | "chat" };

const affirmative = /^(?:yes(?: please)?|sure|ok(?:ay)?|go ahead|(?:please )?(?:add|save)(?: it)?(?: to (?:my |the )?calendar)?|use (?:it|that)|好(?:的)?|可以|加上吧|添加|はい|お願いします|追加して)$/i;
const negative = /^(?:no(?: thanks)?|skip(?: it)?|cancel|not now|不用|不要|跳过|いいえ|今回はいいです|スキップ)$/i;

/** Only a direct user decision bypasses the read-only calendar conversation. */
export function parseCalendarReviewReply(reply: string): Reply {
  const text = reply.normalize("NFKC").trim().toLowerCase().replace(/[.!。！]+$/, "");
  if (affirmative.test(text)) return { action: "accept" };
  if (negative.test(text)) return { action: "skip" };
  if (/^(?:use (?:the )?(?:placeholder|tentative end)|用暂定时间|仮の終了時刻で)$/.test(text)) return { action: "placeholder" };
  return { action: "chat" };
}
