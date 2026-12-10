import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Routine reads from the browser go through `startBackoffPolling` or `startVisiblePolling`, so that
 * one place decides about hidden tabs and idle back-off. A hand-rolled interval ticks in every idle tab.
 * Short-lived, user-triggered or purely visual timers are listed here with the reason.
 */
const allowed = new Map<string, string>([
  ["components/settings/DesktopAppSettings.tsx", "an update check or download in progress, until it settles"],
  ["components/manager-workspace/ManagerConversationSurface.tsx", "history age label, no request"],
  ["components/manager-workspace/RoutineBriefingThread.tsx", "clock display, no request"],
  ["components/manager-workspace/ManagerWorkspaceProvider.tsx", "email setup wizard, while the wizard is open"],
  ["components/manager-workspace/ProjectsSurface.tsx", "20 bounded attempts after an action"],
  ["components/manager-workspace/inbox/mailbox-panel.tsx", "a send in progress, until it settles"],
  ["components/email/EmailSendSafetyProvider.tsx", "sends in progress, until they settle"],
  ["components/today/today-source-loader.ts", "clock tick, no request"],
  ["components/product-guide/guide-workspace.tsx", "layout measurement"],
  ["components/extensions/journal/Voice.tsx", "recording clock while the user records, no request"],
  ["lib/server/", "server code"],
  ["app/api/changes/route.ts", "server keep-alive comment on the live update stream, no request"],
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name) ? [path] : [];
  });
}

/** A listed file is exempt for the one timer its reason describes; a second one is a new timer. */
const timersIn = (source: string) => (source.match(/\bsetInterval\s*\(/g) ?? []).length;
const allowedCount = (path: string) => {
  for (const [entry] of allowed) {
    if (entry.endsWith("/") ? path.startsWith(entry) : path === entry) return entry.endsWith("/") ? Infinity : 1;
  }
  return 0;
};

describe("routine browser polling", () => {
  it("uses the shared helpers instead of hand-rolled intervals", () => {
    const root = join(process.cwd(), "src");
    const offenders = files(root)
      .map(path => path.slice(root.length + 1).replaceAll("\\", "/"))
      .filter(path => path !== "lib/visible-polling.ts")
      .filter(path => timersIn(readFileSync(join(root, path), "utf8")) > allowedCount(path));
    expect(offenders).toEqual([]);
  });

  it("only lists files that still have the timer they are exempt for", () => {
    const root = join(process.cwd(), "src");
    const stale = [...allowed.keys()]
      .filter(entry => !entry.endsWith("/"))
      .filter(entry => timersIn(readFileSync(join(root, entry), "utf8")) === 0);
    expect(stale).toEqual([]);
  });
});
