// @ts-check
/**
 * Desktop installers (Phase 5a). Build the app first with
 * `npm run desktop:build`, then run `npm run desktop:package`.
 *
 * The installers are unsigned until code signing is set up. electron-builder
 * reads signing settings from the environment (CSC_LINK, CSC_KEY_PASSWORD and
 * the Apple notarisation variables), so adding them changes nothing here.
 *
 * ALBARQUE_SMOKE_BUILD=1 keeps the inspector fuse on, because Playwright
 * drives Electron through it. Never ship that build.
 */
const smokeBuild = process.env.ALBARQUE_SMOKE_BUILD === "1";
// "beta" for 0.2.0-beta.1, "dev" for 0.2.1-dev.42, null for a stable version.
const prerelease = /^[^-+]+-([^.+]+)/.exec(require("./package.json").version)?.[1] ?? null;

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "com.albarque.app",
  productName: "Albarque",
  executableName: "albarque",
  copyright: "Copyright © Albarque contributors",
  directories: { output: smokeBuild ? "dist-desktop/smoke" : "dist-desktop" },
  // What the packaged app runs: the main process, the built Next.js app and
  // the files it reads at run time. node_modules is added by electron-builder
  // (production dependencies only).
  files: [
    "package.json",
    "next.config.mjs",
    "desktop/**/*",
    "!desktop/**/*.test.mjs",
    ".next/**/*",
    "!.next/cache/**",
    "!.next/trace",
    "!.next/types/**",
    "public/**/*",
    "messages/**/*",
    "db/migrations/*.sql"
  ],
  asar: true,
  // Electron's security switches, set in the binary itself. See
  // https://www.electronjs.org/docs/latest/tutorial/fuses
  electronFuses: {
    // ELECTRON_RUN_AS_NODE would turn the app into a plain Node.js runtime.
    runAsNode: false,
    // NODE_OPTIONS could load arbitrary code into the app.
    enableNodeOptionsEnvironmentVariable: false,
    // --inspect would let another program run code in the main process.
    enableNodeCliInspectArguments: smokeBuild,
    enableCookieEncryption: true,
    // Load the app only from app.asar, and check it where the OS supports it.
    onlyLoadAppFromAsar: true,
    enableEmbeddedAsarIntegrityValidation: true,
    // The window loads the local server over http, never file://.
    grantFileProtocolExtraPrivileges: false
  },
  win: {
    target: ["nsis"],
    icon: "desktop/icons/albarque.ico"
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    // The data folder holds the user's mail and keys; uninstalling keeps it.
    deleteAppDataOnUninstall: false
  },
  mac: {
    target: ["dmg", "zip"],
    category: "public.app-category.productivity",
    icon: "public/brand/albarque-logo.png"
  },
  linux: {
    target: ["AppImage", "deb"],
    category: "Office",
    icon: "public/brand/albarque-logo.png",
    synopsis: "Local-first email with an AI assistant",
    maintainer: "Albarque contributors"
  },
  // Updates come from this repository's GitHub releases (desktop/updates.mjs).
  // The packaged app reads this from resources/app-update.yml. Builds upload
  // only with --publish (the release and development build workflows), into
  // the draft release the workflow creates and later publishes; CI passes
  // --publish never. A pre-release's update file is named after its channel
  // (beta.yml, dev.yml rather than latest.yml), which is the file the app asks
  // for on that channel.
  publish: [{ provider: "github", owner: "SYU8384", repo: "albarque", releaseType: "draft", ...(prerelease ? { channel: prerelease } : {}) }]
};
