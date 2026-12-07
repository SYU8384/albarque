import { localizedCopy } from "@/lib/preferences";
import type { AgentResponsePayload } from "./types";

/** A small diagnostic vocabulary, never raw exception text or upstream bodies. */
export function managerFailureDiagnostic(raw: unknown): string {
  if (typeof raw !== "string") return "runtime_unavailable";
  if (/^(?:MEMORY_[A-Z_]+|CONVERSATION_CONTEXT_UNAVAILABLE|CONVERSATION_NOT_FOUND)$/.test(raw)) return "context_unavailable";
  if (raw === "NATIVE_EXECUTION_FAILED") return "native_execution_failed";
  if (raw === "LLM_BLOCKED: account_concurrency_limit") return "account_concurrency_limit";
  return ["capacity_check_unavailable", "usage_recording_unavailable", "connection_resolution_unavailable", "insufficient_balance", "authentication_failed", "capacity_wait", "rate_limited", "invalid_output", "no_compatible_model", "unreachable"].find(code => raw === `LLM_BLOCKED: ${code}` || raw === `LLM_UNCERTAIN: ${code}` || (code === "insufficient_balance" && raw.startsWith(`LLM_BLOCKED: ${code} `))) ?? "runtime_unavailable";
}
export function managerRuntimeFailure(answer: AgentResponsePayload, admin: boolean, locale?: string) {
  const raw = answer.error ?? "";
  const diagnostic = managerFailureDiagnostic(raw);
  const code = diagnostic === "account_concurrency_limit" ? "capacity_wait" : diagnostic;
  const uncertain = raw.startsWith("LLM_UNCERTAIN:");
  const copy = (en: string, zh: string, ja: string) => localizedCopy(locale, en, zh, ja);
  let error = copy("Manager is temporarily unavailable. Please try again later.", "管理助手暂时无法回复。请稍后重试。", "マネージャーは現在応答できません。しばらくしてからお試しください。");
  if (admin) {
    error = code === "insufficient_balance"
      ? (copy("Your AI provider account has run out of credit. Top it up, or choose another provider in Settings > AI providers, then retry.", "AI 服务商账户余额不足。请充值，或在“设置 > AI 服务商”中选择其他服务商，然后重试。", "AIプロバイダーのアカウント残高が不足しています。チャージするか、「設定 > AIプロバイダー」で別のプロバイダーを選んでから再試行してください。"))
      : code === "authentication_failed"
        ? (copy("Your AI provider didn't accept the key. Check it in Settings > AI providers.", "AI 服务商未接受该密钥。请在“设置 > AI 服务商”中检查。", "AIプロバイダーがキーを受け付けませんでした。「設定 > AIプロバイダー」で確認してください。"))
        : (copy("No AI model could complete this request. Check Settings > AI providers, then retry.", "没有可用的 AI 模型处理此请求。请检查“设置 > AI 服务商”，然后重试。", "このリクエストを完了できるAIモデルがありませんでした。「設定 > AIプロバイダー」を確認してから再試行してください。"));
  }
  if (code === "context_unavailable") error = copy("Manager could not load the conversation context. Your message is saved; please try again later.", "无法读取对话上下文。你的消息已保存，请稍后重试。", "会話の内容を読み込めませんでした。メッセージは保存されています。しばらくしてからお試しください。");
  if (code === "capacity_wait" || code === "rate_limited") error = copy("Manager is busy right now. Your message is saved; please try again shortly.", "管理助手暂时繁忙。你的消息已保存，请稍后重试。", "マネージャーは現在混み合っています。メッセージは保存されています。少し待ってからお試しください。");
  if (uncertain) error = copy("The connection ended before the result was confirmed. Check for completed actions before retrying.", "连接在确认结果前中断。重试前请先检查操作是否已完成。", "結果を確認する前に接続が切れました。再試行する前に、操作が完了していないか確認してください。");
  return { error, code: admin || ["context_unavailable", "capacity_wait", "rate_limited"].includes(code) ? code : "runtime_unavailable", retryable: !uncertain, reply: error, citations: [], proposedMutations: [] };
}