// @ts-check
/**
 * Desktop installers (Phase 5a). Build the app first with
 * `npm run desktop:build`, then run `npm run desktop:package`.
 *
 * Public release builds require platform signing credentials. CI and local
 * smoke builds can package the app without access to those credentials.
 *
 * ALBARQUE_SMOKE_BUILD=1 keeps the inspector fuse on, because Playwright
 * drives Electron through it. Never ship that build.
 */
const releaseBuild = process.env.ALBARQUE_RELEASE_BUILD === "1";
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
    "!desktop/oauth-clients.json",
    "!desktop/**/*.test.mjs",
    ".next/**/*",
    "!.next/cache/**",
    "!.next/trace",
    "!.next/types/**",
    "public/**/*",
    "messages/**/*",
    "db/migrations/*.sql"
  ],
  beforePack: require("./scripts/fix-nsis-process-check.cjs").fixNsisProcessCheck,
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
    artifactName: "Albarque-Setup-${version}.${ext}",
    forceCodeSigning: releaseBuild,
    ...(releaseBuild && process.env.ALBARQUE_WINDOWS_PUBLISHER ? {
      signtoolOptions: process.env.ALBARQUE_SIGNING_ENDPOINT ? undefined : { publisherName: process.env.ALBARQUE_WINDOWS_PUBLISHER },
      ...(process.env.ALBARQUE_SIGNING_ENDPOINT ? { azureSignOptions: {
        publisherName: process.env.ALBARQUE_WINDOWS_PUBLISHER,
        endpoint: process.env.ALBARQUE_SIGNING_ENDPOINT,
        codeSigningAccountName: process.env.ALBARQUE_SIGNING_ACCOUNT,
        certificateProfileName: process.env.ALBARQUE_SIGNING_PROFILE,
      }} : {}),
    } : {}),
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
    forceCodeSigning: releaseBuild,
    ...(releaseBuild ? { notarize: true } : {}),
    target: ["dmg", "zip"],
    category: "public.app-category.productivity",
    icon: "public/brand/albarque-logo.png",
    // The microphone, for voice entries in the Diary: macOS asks the user the first time.
    entitlements: "desktop/build/entitlements.mac.plist",
    entitlementsInherit: "desktop/build/entitlements.mac.plist",
    extendInfo: { NSMicrophoneUsageDescription: "Albarque uses the microphone only when you record a voice entry in your diary." }
  },
  linux: {
    target: ["AppImage", "deb"],
    category: "Office",
    icon: "public/brand/albarque-logo.png",
    synopsis: "Local-first email with an AI assistant",
    maintainer: "Albarque contributors"
  },
  // Updates come from this repository's GitHub releases (desktop/updates.mjs).
  // The packaged app reads resources/app-update.yml. Release jobs collect
  // the generated channel manifests and upload them in a protected job.
  publish: [{ provider: "github", owner: "SYU8384", repo: "albarque", releaseType: "draft", ...(prerelease ? { channel: prerelease } : {}) }]
};
