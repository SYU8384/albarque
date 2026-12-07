"use client";
import { useTranslations } from "next-intl";
import ReactMarkdown from "react-markdown";
import type { CanonicalMemoryEntry } from "@/lib/types";

export function MemoryReviewContext({ entry }: { entry: Pick<CanonicalMemoryEntry, "reconciliation"> }) {
  const t = useTranslations("route.memory.reconciliation");
  const context = entry.reconciliation;
  if (!context) return null;
  return <div className="om-memory-reconciliation-context">
    {context.kind ? <p><strong>{t(context.kind)}</strong></p> : null}
    {context.reason ? <details><summary>{t("explanation")}</summary><p>{context.reason}</p></details> : null}
    {context.targets.length ? <details>
      <summary>{t("currentMemory")}</summary>
      {context.targets.map((target) => <div key={target.id}>
        <h4>{target.title}</h4><ReactMarkdown>{target.bodyMd}</ReactMarkdown>
      </div>)}
    </details> : null}
    {context.sources.length ? <details>
      <summary>{t("sources", { count: context.sources.length })}</summary>
      <ul>{context.sources.map((source, index) => <li key={`${source.entryId ?? "source"}:${index}`}>
        <strong>{source.sourceLabel}</strong>{source.observedAt ? <> — <time dateTime={source.observedAt}>{source.observedAt.slice(0,10)}</time></> : null}
        {source.evidenceQuote ? <blockquote>{source.evidenceQuote}</blockquote> : null}
      </li>)}</ul>
    </details> : null}
    {context.targets.length ? <p><strong>{t("proposedMemory")}</strong></p> : null}
  </div>;
}
