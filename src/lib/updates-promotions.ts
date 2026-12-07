/** Wishlist interest does not authorize marketing alerts. Transactional facts survive footer offers. */
export function isUpdatesPromotion(subject:string,body:string){
 const text=(subject+"\n"+body).normalize("NFKC");
 const transactional=/\b(?:your (?:receipt|invoice)|(?:payment|purchase) receipt|(?:your (?:order|booking|reservation|appointment)|your flight).{0,35}(?:confirmed|cancelled|canceled|rescheduled|changed|delayed)|flight cancelled|flight canceled|payment (?:failed|received)|refund (?:issued|processed)|subscription.{0,30}(?:price change|price increase|renewal)|security (?:alert|incident))\b|予約(?:番号|日時|変更|キャンセル)|予約を承りました|お支払い|領収書|配送.{0,15}(?:変更期限|最終変更)|支付失败|预约已确认|订单号|收据|退款/i;
 if(transactional.test(text)&&!/\b(?:book now|buy now|shop now).{0,50}\b(?:confirm|booking)|予約確定で.{0,15}(?:OFF|割引)/i.test(text))return false;
 return /\b(?:on sale|now (?:on )?sale|wishlist.{0,100}(?:sale|discount|off)|(?:sale|discount).{0,100}wishlist|limited[- ]time offer|promo(?:tional)? code|coupon|clearance|special offer|shop now|save (?:up to )?\d+%|\d+\s*%\s*(?:off|discount)|discount(?:ed|s)? (?:offer|sale|code|price)|marketing offer|(?:seasonal|flash|black friday|summer|winter) sale)\b|\bsave (?:up to )?\d+%|\d+\s*%\s*OFF|セール|クーポン|期間限定.{0,15}(?:価格|割引)|\d+\s*%\s*オフ|限时优惠|促销|优惠券|立即抢购/i.test(text);
}

/** Routine platform reminders do not establish that the underlying message needs attention. */
export function updatesEmailExclusion(subject: string, body: string, sender?: string) {
 const address = sender?.match(/<([^<>]+)>\s*$/)?.[1] ?? sender?.trim() ?? "";
 const title = subject.normalize("NFKC").trim();
 const instagram = /^[^@\s<>]+@(?:mail\.)?instagram\.com$/i.test(address);
 const unreadReminder = /^(?:you have (?:an? |one |\d+ )?unread messages?(?: from .+)?|.+からの未読メッセージ\s*\d+\s*件があります)[.!。]?$/i.test(title);
 if (instagram && unreadReminder) return "routine_message_reminder";
 if (isUpdatesPromotion(subject, body)) return "promotion";
}
