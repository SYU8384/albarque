"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useAiCapabilities } from "@/components/manager-workspace/AiFeatureNotice";

type FeatureRow = { feature: string; without: string; with: string };

/** Explains what works without AI and what connecting a provider adds. */
export default function AiFeaturesSettingsPage() {
  const t = useTranslations("settings.aiFeatures");
  const ai = useAiCapabilities();
  const rows = t.raw("rows") as FeatureRow[];
  return <div className="om-ai-features">
    <h2 className="om-section-title">{t("title")}</h2>
    <p className="om-hint" style={{ marginBottom: "var(--space-4)" }}>{t("description")}</p>
    <div className="om-card om-settings-card-head" role="status">
      <div className="om-object-row-body">
        <div className="om-object-row-title">{!ai ? t("statusChecking") : ai.available ? t("statusConnected") : t("statusNotConnected")}</div>
      </div>
      <Link className={ai?.available ? "om-button om-button-secondary" : "om-button om-button-primary"} href={"/settings/runtime" as never}>
        {ai?.available ? t("manage") : t("connect")}
      </Link>
    </div>
    <table className="om-ai-features-table">
      <thead>
        <tr><th scope="col">{t("feature")}</th><th scope="col">{t("without")}</th><th scope="col">{t("with")}</th></tr>
      </thead>
      <tbody>
        {rows.map(row => <tr key={row.feature}>
          <th scope="row">{row.feature}</th>
          <td>{row.without}</td>
          <td>{row.with}</td>
        </tr>)}
      </tbody>
    </table>
    <section className="om-card om-ai-features-privacy" aria-labelledby="ai-features-privacy">
      <h3 id="ai-features-privacy" className="om-object-row-title">{t("privacyTitle")}</h3>
      <p className="om-hint">{t("privacyBody")}</p>
    </section>
  </div>;
}
