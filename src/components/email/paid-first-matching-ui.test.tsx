import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "@/messages/en.json";
import PlanPage from "@/app/[locale]/(app)/settings/plan/page";

const categoryManager = readFileSync("src/components/email/CategoryManager.tsx", "utf8");
vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useOptionalManagerWorkspace: () => ({ userId: "plan-test" })
}));
afterEach(() => vi.unstubAllGlobals());

describe("paid-first matching UI", () => {
  it("shows the three derived plain-language execution classes", () => {
    expect(categoryManager).toContain("c(\"matchingFast\")");
    expect(categoryManager).toContain("c(\"matchingSmartHint\")");
    expect(categoryManager).toContain("c(\"matchingAiFirstHint\")");
  });

  it("shows recent-volume guidance for AI-first confirmation", () => {
    expect(categoryManager).toContain("version.previewTotal");
    expect(categoryManager).toContain("c(\"matchingAiFirstEstimate\"");
  });

  it("omits the upgrade link when the server supplies no valid destination", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      plan: { tier: "free", source: "free", status: "expired", trialEndsAt: null },
      entitlement: { aiFirstAllowance: 0, aiFirstUsed: 0 }
    }))));
    render(<NextIntlClientProvider locale="en" messages={messages}><PlanPage /></NextIntlClientProvider>);
    expect(await screen.findByText("Subscriptions are not yet available.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Subscribe" })).toBeNull();
  });
});
