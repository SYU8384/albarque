"use client";
import { useState } from "react";
import { useLocale } from "next-intl";
import { useProductTransport } from "@/lib/product-transport/context";
import { localizedCopy } from "@/lib/preferences";
import type { EmailTriageV2 } from "@/lib/types";

/** Bulk mail that rules triaged on purpose, without AI: the case "Read with AI" changes. */
export function triagedByRulesAsBulk(triage: Pick<EmailTriageV2, "source" | "reviewState">) {
  return triage.source === "fallback" && triage.reviewState === "not_required";
}

/**
 * Newsletters and other bulk mail are triaged by rules and never become Updates. This offers an
 * exception for one sender: their mail is read with AI from now on, starting with this email.
 */
export function ReadWithAiSender({ messageId, sender, triage }: {
  messageId: string;
  sender?: string;
  triage: Pick<EmailTriageV2, "source" | "reviewState">;
}) {
  const { email } = useProductTransport();
  const locale = useLocale();
  const lc = (en: string, zh: string, ja: string) => localizedCopy(locale, en, zh, ja);
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  if (!email.readSenderWithAi || !sender || (!triagedByRulesAsBulk(triage) && state === "idle")) return null;
  const readSenderWithAi = email.readSenderWithAi;
  if (state === "done") {
    return <p className="om-hint" role="status">{lc(
      `Mail from ${sender} is now read with AI, and Alba can bring it to Today. This email is being read again. Change this in Settings > Categories & Rules.`,
      `来自 ${sender} 的邮件今后由 AI 阅读，Alba 也会把需要注意的放到“今天”。这封邮件正在重新阅读。可在“设置 > 分类与规则”中更改。`,
      `${sender} からのメールは今後 AI が読み、Alba が「今日」に表示することもあります。このメールも読み直しています。「設定 > カテゴリとルール」で変更できます。`,
    )}</p>;
  }
  return <p className="om-hint">
    {lc("A newsletter, sorted by rules without AI. ", "这是订阅邮件，已按规则分类，未经 AI 阅读。", "ニュースレターのため、AI を使わずルールで仕分けました。")}
    <button type="button" className="om-button om-button-secondary" disabled={state === "busy"} onClick={async () => {
      setState("busy");
      try { await readSenderWithAi(messageId, "error"); setState("done"); } catch { setState("error"); }
    }}>{lc(`Read mail from ${sender} with AI`, `用 AI 阅读 ${sender} 的邮件`, `${sender} のメールを AI で読む`)}</button>
    {state === "error" ? <span role="alert"> {lc("That didn't work. Try again.", "操作失败，请重试。", "うまくいきませんでした。もう一度お試しください。")}</span> : null}
  </p>;
}
