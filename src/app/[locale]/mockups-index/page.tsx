import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("mockup");
  return { title: t("metadataTitle") };
}

const SURFACES: { surface: string; key: "chat" | "inbox" | "approvals" | "account" | "appearance" }[] = [
  { surface: "chat", key: "chat" },
  { surface: "inbox", key: "inbox" },
  { surface: "approvals", key: "approvals" },
  { surface: "settings-account", key: "account" },
  { surface: "settings-appearance", key: "appearance" }
];

export default async function MockupsIndex() {
  const t = await getTranslations("mockup");
  return (
    <main style={{ padding: "32px", maxWidth: 720, margin: "0 auto", fontFamily: "var(--font-body)" }}>
      <h1 style={{ fontSize: "1.5rem", fontWeight: 800, marginBottom: "16px" }}>{t("indexTitle")}</h1>
      <p style={{ color: "var(--muted)", marginBottom: "24px" }}>
        {t("indexDescription")}
      </p>
      <ul style={{ listStyle: "none", padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "12px" }}>
        {SURFACES.map((s) => (
          <li key={s.surface}>
            <a
              href={`/mockups?surface=${s.surface}`}
              className="om-button om-button-secondary"
              style={{ display: "block", textAlign: "center" }}
            >
              {t(`settingsIndex.${s.key}`)}
            </a>
          </li>
        ))}
      </ul>
      <p style={{ color: "var(--muted)", marginTop: "32px", fontSize: "0.875rem" }}>
        {t("indexSampleNotice")}
      </p>
    </main>
  );
}
