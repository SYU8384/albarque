/** Only the user's current message grants authority; source evidence does not. */
export function isExplicitCalendarCommand(message: string): boolean {
  const text = message.trim().toLowerCase();
  if (/不要|别|別|无需|無需|しない|しなく|しません/.test(text)) return false;
  if (/^(?:请|請|帮我|幫我|麻烦|麻煩|把|将|將|添加|加入|新增|安排|保存|更新|修改)/.test(text) && /(?:添加|加入|新增|安排|保存|更新|修改).*日[历曆]|日[历曆].*(?:添加|加入|新增|安排|保存|更新|修改)/.test(text)) return true;
  if (/カレンダー(?:に|へ).{0,20}(?:追加|登録|保存|変更|更新)/.test(text) && !/[?？]/.test(text)) return true;
  if (/\b(don['’]?t|do not|never|not yet|perhaps|should (?:i|we)|if (?:i|we|you))\b/.test(text)) return false;
  // "Maybe just add as a whole day event" chooses a way to execute an
  // existing request. A tentative "maybe add" remains a suggestion.
  const commandText = text.replace(/^maybe just (?=add\b[^.!?\n]*\b(?:all|whole)[ -]day event\b)/, "just ");
  if (/\bmaybe\b/.test(commandText)) return false;
  const command = /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:just\s+)?(?:add|put|schedule|create|save|update|change|move)\b[^.!?\n]*(?:\bcalendar\b|\b(?:all|whole)[ -]day event\b)/;
  if (command.test(commandText)) return true;
  // A first-person context clause may precede the imperative. Do not grant
  // authority to third-person requests, quoted text, or reported speech.
  return /^i (?:am|['’]m|have|already|submitted|completed|confirmed|sent|will)\b/.test(commandText)
    && !/["“”>]|\b(?:says?|said|told|wrote|quoted?)\b/.test(commandText)
    && command.test(commandText.split(/[,;\n]/).at(-1)!.trim());
}

export function isCalendarTimingFollowUp(message:string):boolean {
 const text=message.trim().toLowerCase();
 if(/\b(?:don['’]?t|do not|never|not yet|maybe|perhaps|should|if|email|project|task|alarm|note|message)\b|[?？"“”>]/.test(text))return false;
 if(/^(?:(?:the )?location is|at|in)\s+[\p{L}][\p{L}\p{N} .,'’&()-]{1,100}[.!]?$/u.test(text))return true;
 if(/^(?:午後|午前|場所は|時間は|在|地点是|地點是|时间是|時間是)/.test(text))return true;
 return /^(?:(?:please|just)\s+)*(?:make|set|add|put|use|yes|at|from|today|tomorrow|next\s+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|all[ -]day|whole[ -]day|\d)/.test(text)
  && /\b(?:all[ -]day|whole[ -]day|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2}|\d{1,2}(?::\d{2})?\s*(?:am|pm)|(?:at|from)\s+\d{1,2}(?::\d{2})?|\d+(?:\.\d+)?\s*(?:minutes?|mins?|hours?|hrs?))\b/.test(text);
}
/** Only an explicit current-user acceptance can refer to an update's calendar suggestion. */
export function acceptsUpdateCalendarAction(message: string, selectedUpdate: string) {
 if (!/\b(?:add|put|schedule|save|reserve)\b[^.!?\n]{0,160}\bcalendar\b|(?:添加|加入|保存).{0,80}日[历曆]|カレンダー.{0,40}(?:追加|登録)/i.test(selectedUpdate)) return false;
 if (/^(?:yes|sure|okay|ok)(?:[,\s]+please)?[.!。！\s]*$/i.test(message.trim())) return true;
 return /^(?:(?:yes|sure|okay|ok)[,!. ]*)?(?:please\s+)?(?:add (?:it|this)|put (?:it|this) (?:in|on)|go ahead|yes|添加吧|加入吧|加上吧|追加して|お願いします)[.!。！\s]*$/i.test(message.trim());
}
/** Recent rows are newest first and must come from this owner's active chat. */
export function isAuthorizedCalendarContinuation(message:string,history:readonly {role:string;body:string}[]):boolean {
 if(!isCalendarTimingFollowUp(message))return false;
 const rows=[...history];
 // Durable chat admission already stores the current user message.
 if(rows[0]?.role==="user"&&rows[0].body.trim()===message.trim())rows.shift();
 for(let turn=0;turn<3;turn++){
  const question=rows[turn*2],request=rows[turn*2+1];
  if(question?.role!=="assistant"||request?.role!=="user"||!/[?？]/.test(question.body)||!/\b(?:time|date|when|day|long|duration|end|location|where)|時刻|場所|时间|時間|地点|地點\b/i.test(question.body))return false;
  if(isExplicitCalendarCommand(request.body))return true;
  if(!isCalendarTimingFollowUp(request.body))return false;
 }
 return false;
}
