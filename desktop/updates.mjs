// @ts-check
/**
 * Self-updating (Phase 5). The packaged app checks Albarque's GitHub releases
 * when it starts and every few hours, downloads a newer version in the
 * background and installs it when the app quits, or straight away when the
 * user chooses "Restart to update".
 *
 * Release channels: stable versions (0.2.0) reach everyone. Preview versions
 * (0.2.0-beta.1) are GitHub pre-releases that reach only copies with "Get
 * preview updates" on. Development builds (0.2.0-dev.42) come from a workflow
 * run, not a release, and never update themselves (docs/maintenance/releases.md).
 *
 * Kept free of Electron imports: electron-updater's `autoUpdater` and the
 * notification function are passed in, so the logic can be tested.
 */

export const FIRST_CHECK_DELAY_MS = 30_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * @typedef {"unsupported" | "idle" | "checking" | "downloading" | "ready" | "current" | "error"} UpdateStatus
 * @typedef {"stable" | "preview" | "dev"} ReleaseChannel
 * @typedef {{ status: UpdateStatus, currentVersion: string, availableVersion: string | null, progress: number | null, checkedAt: string | null, reason: string | null, channel: ReleaseChannel, preview: boolean }} UpdateState
 * @typedef {{
 *   autoDownload: boolean,
 *   allowPrerelease: boolean,
 *   allowDowngrade: boolean,
 *   autoInstallOnAppQuit: boolean,
 *   logger: unknown,
 *   on(event: string, listener: (...args: any[]) => void): unknown,
 *   checkForUpdates(): Promise<unknown>,
 *   quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
 * }} UpdaterLike
 */

/**
 * The channel a version belongs to, from its pre-release part: none is
 * stable, "dev" is a development build, anything else (beta, rc) a preview.
 * @param {string} version
 * @returns {ReleaseChannel}
 */
export function releaseChannel(version) {
  const prerelease = /^[^-+]+-([^+]+)/.exec(String(version))?.[1];
  if (!prerelease) return "stable";
  return prerelease.split(".")[0] === "dev" ? "dev" : "preview";
}

/**
 * Whether this copy of the app can update itself.
 * @param {{ isPackaged: boolean, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, profile: string | null, hasUpdateConfig: boolean, version?: string }} context
 * @returns {string | null} why not, or null when it can
 */
export function updateUnsupportedReason({ isPackaged, platform, env, profile, hasUpdateConfig, version = "" }) {
  if (!isPackaged) return "development";
  // Replacing a development build with a release would quietly end the test.
  if (releaseChannel(version) === "dev") return "dev-build";
  if (profile) return "profile";
  if (!hasUpdateConfig) return "no-update-source";
  // Only the AppImage can replace itself on Linux; a .deb updates through the package manager.
  if (platform === "linux" && !env.APPIMAGE) return "package-manager";
  return null;
}

/**
 * @param {{
 *   autoUpdater: UpdaterLike,
 *   currentVersion: string,
 *   unsupportedReason: string | null,
 *   preview?: boolean,
 *   notify: (message: { title: string, body: string }) => void,
 *   onChange?: (state: UpdateState) => void,
 *   log?: (message: string) => void,
 *   now?: () => Date,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   setRepeat?: (fn: () => void, ms: number) => unknown
 * }} options
 */
export function createUpdater({
  autoUpdater,
  currentVersion,
  unsupportedReason,
  preview = false,
  notify,
  onChange = () => {},
  log = (message) => console.log(`[updates] ${message}`),
  now = () => new Date(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  setRepeat = (fn, ms) => setInterval(fn, ms)
}) {
  /** @type {UpdateState} */
  let state = {
    status: unsupportedReason ? "unsupported" : "idle",
    currentVersion,
    availableVersion: null,
    progress: null,
    checkedAt: null,
    reason: unsupportedReason,
    channel: releaseChannel(currentVersion),
    preview
  };
  let notifiedVersion = /** @type {string | null} */ (null);
  /** @param {Partial<UpdateState>} patch */
  const update = (patch) => {
    state = { ...state, ...patch };
    onChange(state);
  };

  if (!unsupportedReason) {
    autoUpdater.autoDownload = true;
    // electron-updater turns pre-releases on by itself for a pre-release
    // version; here only the setting decides. Never downgrade: leaving
    // previews keeps the preview until a newer stable version comes out.
    autoUpdater.allowPrerelease = preview;
    autoUpdater.allowDowngrade = false;
    // The app quits through its own path (it stops the server first), so
    // installing on quit is done there, not by electron-updater's quit hook.
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.logger = null;
    autoUpdater.on("checking-for-update", () => update({ status: "checking", reason: null }));
    autoUpdater.on("update-available", (info) => update({ status: "downloading", availableVersion: String(info?.version ?? ""), progress: 0 }));
    autoUpdater.on("update-not-available", () => update({ status: "current", availableVersion: null, progress: null, checkedAt: now().toISOString() }));
    autoUpdater.on("download-progress", (progress) => update({ status: "downloading", progress: Math.round(Number(progress?.percent ?? 0)) }));
    autoUpdater.on("update-downloaded", (info) => {
      const version = String(info?.version ?? "");
      update({ status: "ready", availableVersion: version, progress: 100, checkedAt: now().toISOString() });
      if (notifiedVersion !== version) {
        notifiedVersion = version;
        notify({
          title: `Albarque ${version} is ready`,
          body: "It installs the next time Albarque quits. To install it now, choose Restart to update."
        });
      }
    });
    autoUpdater.on("error", (error) => {
      // Offline, or no release can be read yet: try again at the next check.
      log(`check failed: ${error instanceof Error ? error.message : String(error)}`);
      if (state.status !== "ready") update({ status: "error", progress: null, checkedAt: now().toISOString(), reason: "check-failed" });
    });
  }

  async function check() {
    if (state.status === "unsupported" || state.status === "ready" || state.status === "checking" || state.status === "downloading") return state;
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // Reported through the "error" event.
    }
    return state;
  }

  return {
    state: () => state,
    check,
    start() {
      if (state.status === "unsupported") return;
      setTimer(() => void check(), FIRST_CHECK_DELAY_MS);
      setRepeat(() => void check(), CHECK_INTERVAL_MS);
    },
    /**
     * Turns preview updates on or off, then looks for one straight away.
     * @param {boolean} on
     */
    setPreview(on) {
      if (state.preview === on) return state;
      if (state.status !== "unsupported") autoUpdater.allowPrerelease = on;
      update({ preview: on });
      if (on) void check();
      return state;
    },
    /** True when an update is waiting, so quitting should install it. */
    hasDownloadedUpdate: () => state.status === "ready",
    /**
     * Replaces the app with the downloaded version. `restart` starts it again
     * afterwards ("Restart to update"); a plain quit leaves it closed.
     * @param {{ restart: boolean }} options
     */
    install({ restart }) {
      if (state.status !== "ready") return false;
      autoUpdater.quitAndInstall(true, restart);
      return true;
    }
  };
}
