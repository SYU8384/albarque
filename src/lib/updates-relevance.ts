export const appNotificationRelevanceRule = "Skip routine automated alerts that only point the recipient to another app or site, such as unread messages, mentions, reactions, or generic activity digests. An unread count, a name, a view link, and a generic instruction to check the app are insufficient. Surface an alert only when the triggering email itself states a concrete reason to act, such as a direct request with its substance included, an actionable deadline, an explicit security risk, or a consequential change to an existing commitment. Cite the exact triggering email passage that supplies that reason. If the reason would require opening the app or guessing what is inside, return skip.";

/** Service status is evidence of a sender's claim, not of the recipient's service use. */
export function requiresServiceContext(source: { sender?: string; title: string; body: string }, declared = false) {
  if (declared) return true;
  const automated = /no[._-]?reply|notifications?|billing|support|accounts?|service|cloud|storage/i.test(source.sender ?? "");
  const notice = /storage.{0,35}(?:full|quota|limit)|(?:backups?|uploads?).{0,40}(?:stop|disable|fail)|subscription.{0,50}(?:renew|price|expir)|service.{0,40}(?:shutdown|ending|discontinu)|(?:储存|存储|儲存|ストレージ).{0,20}(?:满|滿|不足|上限)|バックアップ.{0,20}(?:停止|でき)|(?:订阅|訂閱|サブスクリプション).{0,20}(?:价格|価格|到期|更新)/i.test(source.title + "\n" + source.body);
  return automated && notice;
}
export function supportsServiceUsage(quote: string) {
  if (/\b(?:do not|don't|never|no longer|not currently) (?:use|subscribe|store|keep)|\b(?:unused|cancelled|canceled)\b|不(?:使用|用|订阅|再使用)|使っていない|利用していない|利用しません|解約済/i.test(quote)) return false;
  return /\b(?:use|using|subscribe|subscription|store|keep|registered|backups?|archive|renewal|account)\b|使用|订阅|保存|备份|利用|契約|登録|バックアップ/i.test(quote);
}
