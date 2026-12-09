"use client";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Download, FolderOpen, RefreshCw } from "lucide-react";

/** How the master key is protected (desktop/keys.mjs). */
type KeyProtection = "os" | "weak" | "none";
/** desktop/updates.mjs */
type UpdateStatus = "unsupported" | "idle" | "checking" | "downloading" | "ready" | "current" | "error";
type UpdateState = {
  status: UpdateStatus; currentVersion: string; availableVersion: string | null; progress: number | null; checkedAt: string | null; reason: string | null;
  /** Older desktop builds leave these out. */
  channel?: "stable" | "preview" | "dev"; preview?: boolean;
};
type SettingsPatch = { closeToTray?: boolean; openAtLogin?: boolean; previewUpdates?: boolean };
type DesktopSettings = {
  platform: string;
  closeToTray: boolean | null;
  openAtLogin: boolean | null;
  keyProtection?: KeyProtection;
  update?: UpdateState | null;
  version?: string;
  dataFolder?: string;
};
type DesktopBridge = {
  getSettings(): Promise<DesktopSettings>;
  setSettings(patch: SettingsPatch): Promise<DesktopSettings>;
  checkForUpdates?(): Promise<DesktopSettings>;
  installUpdate?(): Promise<DesktopSettings>;
  openDataFolder?(): Promise<boolean>;
};

/** Set by desktop/preload.cjs inside the Albarque desktop window only. */
export function desktopBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : (window as Window & { albarqueDesktop?: DesktopBridge }).albarqueDesktop;
}

const BUSY: UpdateStatus[] = ["checking", "downloading"];

/** Settings that belong to the desktop app itself. In a browser it says where to find them. */
export function DesktopAppSettings() {
  const t = useTranslations("desktopSettings");
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [folderError, setFolderError] = useState(false);
  const [bridged, setBridged] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    const bridge = desktopBridge();
    if (!bridge) return;
    try { setSettings(await bridge.getSettings()); } catch { setError(t("loadError")); }
  }, [t]);

  useEffect(() => { setBridged(Boolean(desktopBridge())); void refresh(); }, [refresh]);

  // While a check or download runs, follow it.
  const status = settings?.update?.status;
  useEffect(() => {
    if (!status || !BUSY.includes(status)) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [status, refresh]);

  async function change(patch: SettingsPatch) {
    const bridge = desktopBridge();
    if (!bridge) return;
    setSaving(true); setError("");
    try { setSettings(await bridge.setSettings(patch)); } catch { setError(t("saveError")); } finally { setSaving(false); }
  }

  async function checkNow() {
    const bridge = desktopBridge();
    if (!bridge?.checkForUpdates) return;
    setError("");
    try { setSettings(await bridge.checkForUpdates()); } catch { setError(t("updates.checkError")); }
  }

  async function installNow() {
    try { await desktopBridge()?.installUpdate?.(); } catch { setError(t("updates.installError")); }
  }

  async function openFolder() {
    setFolderError(false);
    try { setFolderError(!(await desktopBridge()?.openDataFolder?.())); } catch { setFolderError(true); }
  }

  if (bridged === null) return null;
  if (!bridged) return <section className="om-card"><p className="om-hint">{t("browserOnly")}</p></section>;
  if (!settings && !error) return <section className="om-card"><p className="om-hint" role="status">{t("loading")}</p></section>;
  const update = settings?.update ?? null;
  const version = settings?.version ?? update?.currentVersion;

  return (
    <>
      <section className="om-card" aria-labelledby="desktop-updates-title">
        <div className="om-settings-card-head">
          <div className="om-object-row-body">
            <h3 id="desktop-updates-title" className="om-object-row-title">{t("updates.title")}</h3>
            {version ? (
              <div className="om-object-row-meta">
                {t("updates.version", { version })}
                {update?.channel === "preview" || update?.channel === "dev" ? ` · ${t(`updates.channel.${update.channel}`)}` : null}
              </div>
            ) : null}
          </div>
          {update?.status === "ready" ? (
            <button type="button" className="om-button om-button-primary" onClick={() => void installNow()}>
              <Download size={14} aria-hidden="true" />{t("updates.restart")}
            </button>
          ) : update && update.status !== "unsupported" ? (
            <button type="button" className="om-button om-button-secondary" disabled={BUSY.includes(update.status)} onClick={() => void checkNow()}>
              <RefreshCw size={14} aria-hidden="true" />{t("updates.check")}
            </button>
          ) : null}
        </div>
        <p className="om-hint" role="status">{updateMessage(update, t)}</p>
        {update && update.status !== "unsupported" && typeof update.preview === "boolean" ? (
          <>
            <label className="om-check-row">
              <input type="checkbox" checked={update.preview} disabled={saving} onChange={(event) => void change({ previewUpdates: event.target.checked })} />
              {t("updates.preview")}
            </label>
            <p className="om-hint">{t("updates.previewHint")}</p>
          </>
        ) : null}
      </section>

      <section className="om-card" aria-labelledby="desktop-settings-title">
        <h3 id="desktop-settings-title" className="om-card-title">{t("title")}</h3>
        {settings?.closeToTray !== null && settings ? (
          <>
            <label className="om-check-row">
              <input type="checkbox" checked={settings.closeToTray === true} disabled={saving} onChange={(event) => void change({ closeToTray: event.target.checked })} />
              {t("closeToTray")}
            </label>
            <p className="om-hint">{t("closeToTrayHint")}</p>
          </>
        ) : null}
        {settings?.closeToTray === null ? <p className="om-hint">{t("macHint")}</p> : null}
        {settings?.openAtLogin !== null && settings ? (
          <label className="om-check-row">
            <input type="checkbox" checked={settings.openAtLogin === true} disabled={saving} onChange={(event) => void change({ openAtLogin: event.target.checked })} />
            {t("openAtLogin")}
          </label>
        ) : null}
        <p className="om-hint">{t("sleepHint")}</p>
        {error ? <p role="alert">{error}</p> : null}
      </section>

      {settings?.dataFolder ? (
        <section className="om-card" aria-labelledby="desktop-data-title">
          <div className="om-settings-card-head">
            <div className="om-object-row-body">
              <h3 id="desktop-data-title" className="om-object-row-title">{t("dataTitle")}</h3>
              <div className="om-object-row-meta om-desktop-path">{settings.dataFolder}</div>
            </div>
            {desktopBridge()?.openDataFolder ? (
              <button type="button" className="om-button om-button-secondary" onClick={() => void openFolder()}>
                <FolderOpen size={14} aria-hidden="true" />{t("openFolder")}
              </button>
            ) : null}
          </div>
          <p className="om-hint">{t("dataHint")}</p>
          {folderError ? <p className="om-hint" role="alert">{t("openFolderError")}</p> : null}
        </section>
      ) : null}
      {settings?.keyProtection === "weak" ? <p className="om-hint" role="note">{t("keyWeak")}</p> : null}
      {settings?.keyProtection === "none" ? <p className="om-hint" role="note">{t("keyNone")}</p> : null}
    </>
  );
}

function updateMessage(update: UpdateState | null, t: ReturnType<typeof useTranslations>) {
  if (!update) return t("updates.unavailable");
  switch (update.status) {
    case "unsupported":
      if (update.reason === "package-manager") return t("updates.packageManager");
      if (update.reason === "development") return t("updates.development");
      if (update.reason === "dev-build") return t("updates.devBuild");
      return t("updates.unavailable");
    case "checking": return t("updates.checking");
    case "downloading": return t("updates.downloading", { version: update.availableVersion ?? "", progress: update.progress ?? 0 });
    case "ready": return t("updates.ready", { version: update.availableVersion ?? "" });
    case "current": return t("updates.current");
    case "error": return t("updates.error");
    default: return t("updates.idle");
  }
}
