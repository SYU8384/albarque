"use client";
import { useEffect, useRef, useState } from "react";
import { AI_PROVIDER_CHANGED } from "@/components/settings/AiProviderSettings";
import type { AiCapabilities } from "@/lib/ai-capabilities";

/**
 * The AI connection step of first-run setup. It exists only where you can bring
 * your own provider (the desktop app), and it opens by itself at the start of
 * setup while AI readiness says no provider is connected or its key was refused.
 */
export function useAiSetupStep(atStart: boolean) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const startedAtBeginning = useRef(atStart);

  useEffect(() => {
    let active = true;
    let first = true;
    const load = async () => {
      try {
        const response = await fetch("/api/workspace/capabilities", { cache: "no-store" });
        if (!response.ok) return;
        const { ai } = (await response.json()) as { ai?: Partial<AiCapabilities> };
        if (!active || !ai?.ownProvider || !ai.reason) return;
        const connected = ai.reason !== "not_connected" && ai.reason !== "key_rejected";
        setConfigured(connected);
        if (first && startedAtBeginning.current && !connected) setOpen(true);
        first = false;
      } catch { /* Setup continues without the AI step. */ }
    };
    const reload = () => void load();
    reload();
    window.addEventListener(AI_PROVIDER_CHANGED, reload);
    return () => { active = false; window.removeEventListener(AI_PROVIDER_CHANGED, reload); };
  }, []);

  return { supported: configured !== null, configured: configured === true, open, setOpen };
}
