/** Search hints are not relationship evidence. Only typed reference IDs or
 * pre-existing workspace source links can connect separate email threads. */
export type EmailContextReference = { kind: string; value: string };
export type EmailContextLookup = { references: EmailContextReference[]; linkedIds: string[] };
type Source = { id: string; text: string; currentText?: string };

const labels = [
  ["case", "case|ticket|request|案件番号|受付番号|問い合わせ番号|お問い合わせ番号|工单号|案件编号"],
  ["booking", "booking|reservation|PNR|予約番号|予約確認番号|预订编号|預訂編號"],
  ["order", "order|注文番号|订单号|訂單號"],
  ["invoice", "invoice|請求書番号|发票号|發票號"],
  ["contract", "contract|契約番号|合同编号|合約編號"],
  ["application", "application|申請番号|申请编号|申請編號"],
  ["project", "project|プロジェクト番号|项目编号|專案編號"],
] as const;

export function emailContextReferences(text: string): EmailContextReference[] {
  const references = new Map<string, EmailContextReference>();
  const sample = text.normalize("NFKC");
  for (const [kind, names] of labels) {
    const pattern = new RegExp(`(?:\\b(${names.split("|").filter(name => /^[a-z]+$/i.test(name)).join("|")})\\b|(${names.split("|").filter(name => !/^[a-z]+$/i.test(name)).join("|")}))\\s*(?:(?:number|no\\.?|id|reference)\\b\\s*)?[#:：№-]?\\s*([a-z0-9][a-z0-9_-]{3,63})(?![a-z0-9_-])`, "giu");
    for (const match of sample.matchAll(pattern)) {
      const value = match[3].toUpperCase();
      // Ordinary words, dates and years are not stable reference identifiers.
      const strongLabel = /number|no\.|\bid\b|reference|PNR|番号|编号|編號|号/iu.test(match[0]);
      if (!/\d/.test(value) && !(strongLabel && /^[A-Z]{6,10}$/.test(match[3]))) continue;
      if (/^(?:19|20)\d{2}(?:[-_]\d{1,2}[-_]\d{1,2}|\d{4})?$/.test(value)) continue;
      references.set(kind + ":" + value, { kind, value });
    }
  }
  return [...references.values()].slice(0, 8);
}

const needsEarlierContext = /\b(?:earlier|previous|prior|original|separate|other)\s+(?:[\p{L}\p{N}-]+\s+){0,2}(?:email|message|agreement|contract|booking|reservation|order|invoice|request|application|schedule|deadline)\b|\bas (?:we )?(?:agreed|discussed)\b|\b(?:revised|changed|amended|cancelled|canceled)\s+(?:[\p{L}\p{N}-]+\s+){0,2}(?:booking|reservation|order|contract|schedule|deadline)\b|(?:以前|前回|先日|別の|元の).{0,20}(?:メール|契約|予約|申請|期限|日程)|(?:契約|予約|日程|期限).{0,12}(?:変更|修正|取消|キャンセル)|(?:此前|之前|原先|另一|之前的).{0,16}(?:邮件|合同|预订|订单|申请|日程|截止)|(?:合同|预订|订单|日程|截止).{0,12}(?:变更|更改|取消)/iu;

export function planEmailContextLookup(trigger: Source, thread: Source[], linkedIds: string[] = []): EmailContextLookup | undefined {
  if (!needsEarlierContext.test(trigger.currentText ?? trigger.text)) return;
  const references = emailContextReferences(trigger.text);
  const existing = thread.filter(source => source.id !== trigger.id).flatMap(source => emailContextReferences(source.text));
  const missing = references.filter(reference => !existing.some(other => other.kind === reference.kind && other.value === reference.value));
  if (references.length) return missing.length ? { references: missing.slice(0, 3), linkedIds: [] } : undefined;
  const inThread = new Set(thread.map(source => source.id));
  const remaining = [...new Set(linkedIds)].filter(id => !inThread.has(id)).slice(0, 6);
  return remaining.length ? { references: [], linkedIds: remaining } : undefined;
}

export function emailContextConnection(lookup: EmailContextLookup, candidate: Source): boolean {
  if (lookup.linkedIds.includes(candidate.id)) return true;
  return emailContextReferences(candidate.text).some(reference => lookup.references.some(other =>
    other.kind === reference.kind && other.value === reference.value));
}
