import type { MailAccount } from "./email-accounts";

export function mailAccountHealth(account: MailAccount, now = Date.now()) {
  if (account.enabled === false) return "paused";
  if (account.status !== "connected") return account.status;
  if (account.transport === "legacy_smtp") return "send_only";
  if (account.last_error) {
    return account.retry_at && Date.parse(account.retry_at) > now ? "retry_wait" : "sync_failed";
  }
  return account.last_sync_at ? "synced" : "pending";
}

export function mailAccountHealthLabel(health: ReturnType<typeof mailAccountHealth>, language: boolean | "ja") {
  const labels = {
    paused: ["Paused", "已暂停", "一時停止中"],
    disconnected: ["Disconnected", "已断开", "未接続"],
    reauth_required: ["Reconnect required", "需要重新连接", "再接続が必要"],
    setup_required: ["Setup required", "需要设置", "設定が必要"],
    send_only: ["Sending only — reconnect to import mail", "仅支持发信，请重新连接以导入邮件", "送信のみ。受信メールを取り込むには再接続が必要です"],
    retry_wait: ["Sync interrupted — waiting to retry", "同步中断，等待重试", "同期が中断しました。再試行を待機中"],
    sync_failed: ["Sync interrupted — retry available", "同步中断，可以重试", "同期が中断しました。再試行できます"],
    synced: ["Last sync succeeded", "最近一次同步成功", "前回の同期は成功しました"],
    pending: ["Waiting for first sync", "等待首次同步", "初回同期を待機中"],
  };
  return labels[health][language === "ja" ? 2 : language ? 1 : 0];
}

export function mailStatusDate(value: string | null, language: boolean | "ja") {
  if (!value || !Number.isFinite(Date.parse(value))) return language === "ja" ? "記録なし" : language ? "暂无记录" : "Not recorded";
  return new Intl.DateTimeFormat(language === "ja" ? "ja" : language ? "zh-CN" : "en", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}
