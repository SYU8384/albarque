"use client";
import { useEffect, useRef, useState } from "react";
import { AI_PROVIDER_CHANGED } from "@/components/settings/AiProviderSettings";

/**
 * The AI connection step of first-run setup. It exists only where you can bring
 * your own provider (the desktop app; elsewhere the route answers 404), and it
 * opens by itself at the start of setup while no provider is saved.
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
        const response = await fetch("/api/workspace/ai-provider", { cache: "no-store" });
        if (!response.ok) return;
        const status = (await response.json()) as { configured?: unknown };
        if (!active || typeof status.configured !== "boolean") return;
        setConfigured(status.configured);
        if (first && startedAtBeginning.current && !status.configured) setOpen(true);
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
