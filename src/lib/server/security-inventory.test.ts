// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

function walkFiles(dir: string, suffix: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, suffix));
    } else if (entry.name.endsWith(suffix)) {
      results.push(full);
    }
  }
  return results;
}

const PUBLIC_API_ALLOWLIST = new Set([
  "src/app/api/auth/request-access/route.ts",
  "src/app/api/auth/sign-up/route.ts",
  "src/app/api/desktop/install/windows/preview/route.ts",
  "src/app/api/email/resend-webhook/route.ts",
  "src/app/api/email/verification/route.ts",
  "src/app/api/email/verify-forwarding/route.ts",
  "src/app/api/mobile/app-update/route.ts",
  "src/app/api/updates/device-enrollment/route.ts",
  "src/app/api/updates/device-refresh/route.ts",
  "src/app/api/webhooks/gmail-push/route.ts",
]);

const AUTH_GUARD_PATTERN =
  /withRouteAuth|requireAuthenticatedUser|requireInternalCronAuth|requireCronSecret|verifyResendWebhook|verifyGmailPush|verifyRuntimeToolAuth|executeAgentRequest|getReviewQueue|isEmailTriageWorkerControlAuthorized|export\s*\{[^}]+\}\s*from\s*["']@\/app\/api\/|ALBARQUE_OPENCLAW_SYNC_TOKEN|ALBARQUE_INTERNAL_JOB_TOKEN|CRON_SECRET|authorization/i;

describe("security inventory gate", () => {
  it("requires every API route to declare an authentication or signature guard (or be explicitly allowlisted)", () => {
    const root = process.cwd();
    const routes = walkFiles(join(root, "src/app/api"), "route.ts")
      .map((abs) => relative(root, abs).replace(/\\/g, "/"))
      .sort();

    expect(routes.length).toBeGreaterThan(50);

    const unguarded: string[] = [];
    for (const rel of routes) {
      if (PUBLIC_API_ALLOWLIST.has(rel)) continue;
      const content = readFileSync(join(root, rel), "utf8");
      if (!AUTH_GUARD_PATTERN.test(content)) {
        unguarded.push(rel);
      }
    }

    expect(unguarded).toEqual([]);
  });
});
