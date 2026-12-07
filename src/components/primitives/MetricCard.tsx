import type { ReactNode } from "react";

export type MetricCardTone = "neutral" | "safe" | "review" | "muted";

export function MetricCard({
  label,
  value,
  tone = "neutral"
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: MetricCardTone;
}) {
  const toneClass = tone === "neutral" ? "" : tone;
  return (
    <div className={"om-admin-metric" + (toneClass ? " " + toneClass : "")}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function MetricGrid({ children, "aria-label": ariaLabel }: { children: ReactNode; "aria-label"?: string }) {
  return <div className="om-admin-metrics" aria-label={ariaLabel}>{children}</div>;
}
