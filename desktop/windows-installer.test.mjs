import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { windowsProcessCheckTemplate, windowsProcessCheckTemplatePath } from "../scripts/fix-nsis-process-check.cjs";

const upstream = readFileSync(windowsProcessCheckTemplatePath, "utf8");

describe("Windows installer process check", () => {
  it("patches the locked NSIS template once and rejects unexpected upstream edits", () => {
    const patched = windowsProcessCheckTemplate(upstream);
    expect(patched.match(/if \(@\(Get-CimInstance/g)).toHaveLength(1);
    expect(patched).toContain('{$$_.Path -and $$_.Path.StartsWith');
    expect(windowsProcessCheckTemplate(patched)).toBe(patched);
    expect(() => windowsProcessCheckTemplate("unexpected template")).toThrow(/NSIS process check/);
  });

  it.skipIf(process.platform !== "win32")("detects one matching process in Windows PowerShell 5.1", () => {
    const declare = 'function Get-CimInstance { CimCmdlets\\Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + $PID) }';
    const command = windowsProcessCheckTemplate(upstream).split(/\r?\n/)
      .find(line => line.includes("if (@(Get-CimInstance"))
      .split(' -C "')[1].replace(/"`$/, "").replaceAll("$$", "$");
    const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const path = powershell.replace(/\\powershell\.exe$/i, "");
    expect(() => execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      declare + "; " + command.replace("$INSTDIR", path)], { stdio: "pipe" })).not.toThrow();
  });
});
