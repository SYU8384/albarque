// electron-builder 26.18.0 calls Windows PowerShell 5.1. A single
// CimInstance has no Count there, so NSIS misses the last running process.
// See https://github.com/electron-userland/electron-builder/issues/10454.
const { readFileSync, writeFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { dirname, join } = require("node:path");

const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const template = join(dirname(builderRequire.resolve("app-builder-lib/package.json")),
  "templates", "nsis", "include", "allowOnlyOneInstallerInstance.nsh");

const original = "if ((Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')}).Count -gt 0)";
const fixed = original.replace("if ((", "if (@(");

function windowsProcessCheckTemplate(source) {
  if (source.split(original).length === 2 && !source.includes(fixed)) return source.replace(original, () => fixed);
  if (!source.includes(original) && source.split(fixed).length === 2) return source;
  throw new Error("Unexpected electron-builder NSIS process check. Recheck the Windows installer workaround.");
}

function fixNsisProcessCheck({ electronPlatformName }) {
  if (electronPlatformName !== "win32") return;
  const source = readFileSync(template, "utf8");
  const patched = windowsProcessCheckTemplate(source);
  if (patched !== source) writeFileSync(template, patched);
}

module.exports = { fixNsisProcessCheck, windowsProcessCheckTemplate, windowsProcessCheckTemplatePath: template };
