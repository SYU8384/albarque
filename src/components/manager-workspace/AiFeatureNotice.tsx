"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import type { AiCapabilities } from "@/lib/ai-capabilities";

export function useAiCapabilities(identity = "current", workflow?: "chat") {
  const { workspaceOps } = useProductTransport();
  const [state, setState] = useState<{ identity: string; ai: AiCapabilities }>();
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await workspaceOps.capabilities({ workflow, signal: controller.signal });
        if (!response.ok) return;
        const payload = response.value;
        if (!controller.signal.aborted && payload.ai) setState({ identity, ai: payload.ai });
      } catch { /* Keep manual controls available if capability lookup fails. */ }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); };
  }, [identity, workflow, workspaceOps]);
  return state?.identity === identity ? state.ai : undefined;
}

export function AiFeatureNotice({ ai }: { ai?: AiCapabilities }) {
  const interfaceLocale = useLocale(), zh = interfaceLocale === "zh-CN";
  if (!ai || ai.available) return null;
  return <p role="status" className="quiet">
    {ai.permitted
      ? (interfaceLocale === "ja" ? "AIアシスタントは一時的に利用できません。手動機能は利用可能です。" : zh ? "AI 助手暂时不可用，手动功能仍可正常使用。" : "AI assistance is temporarily unavailable. Manual features remain available.")
      : (interfaceLocale === "ja" ? "手動機能は無料です。AIアシスタントは有料機能です。" : zh ? "手动功能免费使用。AI 助手为付费功能。" : "Manual features are free. AI assistance is a paid feature.")}
    {!ai.permitted && ai.upgradeUrl ? <> <a href={ai.upgradeUrl}>{(interfaceLocale === "ja" ? "アップグレード" : zh ? "升级" : "Upgrade")}</a></> : null}
  </p>;
}
