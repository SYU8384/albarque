import { classifyEmailBroadcast, isNoActionAcknowledgement } from "./email-triage-classification";
import type { EmailRelevanceInput } from "./email-triage-types";

/** Senders that are never a person writing to you. */
const automatedSenderPattern = /(?:^|[._+-])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|notifications?|alerts?|mailer[-_]daemon|postmaster|bounces?|newsletter)@/i;
/** Shared role addresses: a reply from one counts, a question out of the blue does not. */
const roleSenderPattern = /(?:^|[._+-])(?:news|marketing|promotions?|updates?|info|support|billing|accounts?|hello|team|sales)@/i;

/** A direct question or request, in English, Japanese or Chinese. */
const questionPattern = /[?？]|\b(?:can you|could you|would you|will you|let me know|please (?:reply|respond|confirm|send|share|check|review|advise)|are you (?:free|available)|what do you think)\b|(?:いかがでしょうか|でしょうか|ますか|ませんか|教えてください|ご確認ください|お知らせください|吗|能否|可以.{0,12}吗|请(?:回复|确认|告诉))/i;

/** How many To and Cc addresses an email can have and still be addressed to you personally. */
const PERSONAL_RECIPIENT_LIMIT = 6;

export type DirectAttention = "reply_to_you" | "direct_question";

/**
 * Without AI, the one Needs action signal that is safe to read from headers and text: a person
 * (not a list, broadcast or automated sender) writing to a few people, who either replies to the
 * last email in a conversation you sent, or asks a question in their own words.
 */
export function directPersonalAttention(
  event: EmailRelevanceInput & { to?: string[]; cc?: string[] },
  input: { authoredText: string; conversation?: Array<{ direction: "incoming" | "outgoing" }>; answersOwnEmail?: boolean },
): DirectAttention | undefined {
  if (event.listId || event.listUnsubscribe || (event.bulkIndicators?.length ?? 0) > 0) return undefined;
  const address = (event.from.match(/<([^>]+)>/)?.[1] ?? event.from).trim().toLowerCase();
  if (!address.includes("@") || automatedSenderPattern.test(address)) return undefined;
  if ((event.to?.length ?? 0) + (event.cc?.length ?? 0) > PERSONAL_RECIPIENT_LIMIT) return undefined;
  if (isNoActionAcknowledgement(event)) return undefined;
  const conversation = input.conversation ?? [];
  // The email itself is last; the one before it is what it answers.
  if (input.answersOwnEmail || (conversation.length >= 2 && conversation.at(-1)?.direction === "incoming" && conversation.at(-2)?.direction === "outgoing")) return "reply_to_you";
  if (roleSenderPattern.test(address) || classifyEmailBroadcast(event).broadcast) return undefined;
  const authored = input.authoredText.trim();
  if (authored && questionPattern.test(authored)) return "direct_question";
  return undefined;
}
