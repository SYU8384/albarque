"use client";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { workspaceStorageKeyForUser } from "@/lib/auth";
import { navigateClient } from "@/lib/client-navigation";
import { createGuideTransport, GUIDE_USER } from "./sample-transport";
import { validGuideStep } from "./protocol";
import { ASSISTANT_NAME } from "@/lib/assistant-name";
const Workspace = dynamic(() => import("./guide-workspace").then(module => module.GuideWorkspace), { ssr: false });

/** This component lives outside the authenticated app layout and only runs embedded. */
export function ProductGuideFrame() {
  const locale = useLocale(), t = useTranslations("interactiveGuide");
  const [environment, setEnvironment] = useState<{ sample: ReturnType<typeof createGuideTransport>; session: string; assistantName: string; initialStep: number }>();
  useEffect(() => {
    if (window.parent === window) return;
    const params = new URLSearchParams(location.search), session = params.get("session") ?? "";
    if (!/^[\w-]{16,100}$/.test(session)) return;
    const assistantName = ASSISTANT_NAME;
    const requested = Number(params.get("step")), initialStep = validGuideStep(requested) ? requested : 0;
    const sample = createGuideTransport(locale, assistantName), nativeFetch = window.fetch;
    window.fetch = sample.fetch;
    try { localStorage.removeItem(workspaceStorageKeyForUser(GUIDE_USER)); } catch { /* Examples also work without storage. */ }
    // Guide navigation stays in this frame; unrelated settings/download links stay inert.
    const allowed = new Set(["today", "manager", "projects", "calendar", "relationships", "knowledge"]);
    const contain = (event: MouseEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      const nav = element?.closest<HTMLButtonElement>(".om-nav-item");
      const anchor = element?.closest<HTMLAnchorElement>("a[href]");
      if (anchor && ((anchor.closest(".om-today-activity-history") && anchor.pathname === "/updates") ||
        (anchor.closest(".om-updates-history-header") && anchor.pathname === "/today")) && anchor.origin === location.origin) {
        event.preventDefault(); event.stopPropagation(); navigateClient(anchor.pathname); return;
      }
      if (anchor?.closest(".recurring-task-matches") && anchor.origin === location.origin
        && anchor.pathname === "/knowledge" && anchor.search === "?view=files&file=11111111-1111-4111-8111-111111111111") {
        event.preventDefault(); event.stopPropagation(); navigateClient(anchor.pathname + anchor.search); return;
      }
      if ((nav && !allowed.has(nav.dataset.guideNav ?? "")) || (anchor && !anchor.getAttribute("href")?.startsWith("#"))) { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener("click", contain, true);
    const paths = ["/today", "/today", "/today", "/today", "/today", "/manager", "/projects", "/projects?project=10000000-0000-4000-8000-000000000001", "/projects?project=10000000-0000-4000-8000-000000000001", "/projects?project=10000000-0000-4000-8000-000000000001", "/calendar", "/relationships", "/knowledge?view=notes", "/knowledge?view=notes", "/manager?tab=tasks&kind=recurring", "/knowledge?view=files&file=11111111-1111-4111-8111-111111111111"];
    navigateClient(paths[initialStep], { replace: true });
    setEnvironment({ sample, session, assistantName, initialStep });
    return () => { window.fetch = nativeFetch; document.removeEventListener("click", contain, true); };
  }, [locale]);
  return environment ? <Workspace {...environment} /> : <p role="status">{t("loading")}</p>;
}
