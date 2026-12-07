import type { EmailDraftState, PendingEmailDraft } from "./types";
import { localizedCopy } from "./preferences";

/** Status label for a Sent row; mail sent from another app has no Albarque delivery tracking. */
export function sentMailStatus(item: Pick<PendingEmailDraft, "origin" | "state">, locale: string) {
  if (item.origin !== "mailbox") return emailDeliveryStatus(item.state, locale.startsWith("zh"));
  return {
    label: localizedCopy(locale, "Sent from your mailbox", "从邮箱发送", "メールボックスから送信"),
    detail: localizedCopy(locale, "Sent outside Albarque and synced from your mailbox's Sent folder.", "在 Albarque 之外发送，已从邮箱的已发送文件夹同步。", "Albarque 以外から送信され、メールボックスの送信済みフォルダから同期されました。"),
    canSend: false,
  };
}

export function emailDeliveryStatus(state: EmailDraftState, zh: boolean) {
  const labels: Record<EmailDraftState, [string, string]> = {
    draft: ["Not sent", "待发送"], rejected: ["Discarded", "已弃用"],
    sending: ["Sending", "发送中"], sent: ["Accepted by provider", "服务商已接受"],
    delivered: ["Delivered", "已送达"], failed: ["Send failed", "发送失败"],
    bounced: ["Bounced", "已退信"], complained: ["Complaint received", "收到投诉"],
    delivery_unknown: ["Send result pending confirmation", "发送结果待确认"],
  };
  const details: Partial<Record<EmailDraftState, [string, string]>> = {
    sent: ["The provider accepted this message. This does not confirm delivery to the recipient.", "服务商已接受邮件，尚不代表收件人已收到。"],
    sending: ["Sending is in progress. Do not send again; refresh the status shortly.", "正在发送，请勿再次发送，稍后刷新状态。"],
    delivery_unknown: ["The message may already have been sent. Check Sent in the original mailbox and refresh the status before taking any further action. Do not resend.", "邮件可能已经发出。请先检查原邮箱的已发送文件夹，再刷新状态；请勿重复发送。"],
    failed: ["Your draft is saved. Review the sending account and try again when ready.", "草稿已保留，请检查发件邮箱后重试。"],
  };
  return { label: labels[state][zh ? 1 : 0], detail: details[state]?.[zh ? 1 : 0],
    canSend: ["draft", "failed", "bounced", "complained"].includes(state) };
}
