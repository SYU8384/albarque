export function isUpdatesDraftRequest(text: string) {
  if (/\b(?:do not|don't|not yet|without)\b.*\b(?:draft|write|compose)\b|不要.*(?:草稿|邮件|回复)/i.test(text)) return false;
  return /^(?:please\s+)?draft(?:\s+(?:it|this))?[.!]?$/i.test(text.trim()) || /^(?:(?:please|can you|could you|would you|help me|I'd like you to)\s+)*(?:draft|write|compose|prepare|make|create)\b.{0,100}\b(?:reply|email|mail|response|draft)\b/i.test(text.trim()) || /^(?:请|帮我|麻烦|可以)?(?:起草|写|草拟|生成).{0,40}(?:邮件|回复|草稿)/.test(text.trim()) || /(?:返信|メール).{0,20}(?:下書き|草案).{0,20}(?:作成|書いて|お願い)/.test(text.trim());
}
