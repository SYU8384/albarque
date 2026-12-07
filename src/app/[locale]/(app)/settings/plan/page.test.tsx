import { render, screen, waitFor, act } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import PlanPage from "./page";

vi.mock("@/components/manager-workspace/ManagerWorkspaceProvider", () => ({
  useOptionalManagerWorkspace: () => ({ userId: "designated-test" })
}));
afterEach(() => vi.unstubAllGlobals());
function renderPlan() {
  return render(<NextIntlClientProvider locale="en" messages={messages}><PlanPage /></NextIntlClientProvider>);
}
function respond(plan: Record<string, unknown>) {
  return new Response(JSON.stringify({
    plan, entitlement: { aiFirstAllowance: null, aiFirstUsed: 0 }
  }));
}
it("shows a clear unavailable state rather than a dead checkout", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => respond({ tier: "free", source: "free", status: "expired" })));
  renderPlan();
  expect(await screen.findByText("Subscriptions are not yet available.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Subscribe" })).toBeNull();
  expect(screen.queryByText(/Expired/)).toBeNull();
});
it("links only to the configured subscription URL and updates after focus", async () => {
  const fetch = vi.fn(async () => respond({ tier: "free", source: "free", status: "expired", upgradeUrl: "https://checkout.example/subscribe" }));
  vi.stubGlobal("fetch", fetch);
  renderPlan();
  const link = await screen.findByRole("link", { name: "Subscribe" });
  expect(link).toHaveAttribute("href", "https://checkout.example/subscribe");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  fetch.mockImplementation(async () => respond({ tier: "pro", source: "grandfathered_alpha", status: "active" }));
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Subscribe" })).toBeNull());
  expect(screen.getByText("Alpha access")).toBeVisible();
});
it("shows trial provenance and expiry without implying a payment", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => respond({ tier: "pro", source: "temporary_trial", status: "trial", trialEndsAt: "2030-01-01T00:00:00Z" })));
  renderPlan();
  expect(await screen.findByText(/Trial access.*Trial until/)).toBeVisible();
  expect(screen.queryByText("Subscription access")).toBeNull();
});
it("reports a failed lookup without assigning a plan", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Unavailable" }), { status: 503 })));
  renderPlan();
  expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
  expect(screen.queryByLabelText("Current plan: Free")).toBeNull();
});
it("retains the trial end date after a trial has expired", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => respond({ tier: "free", source: "temporary_trial", status: "expired", trialEndsAt: "2020-01-01T00:00:00Z" })));
  renderPlan();
  expect(await screen.findByText(/Trial access.*Trial until.*Expired/)).toBeVisible();
});
it.each([
  ["free", "free", "expired", "Free access has no paid subscription."],
  ["pro", "grandfathered_alpha", "active", "Your Pro access comes from an Alpha grant."],
  ["pro", "temporary_trial", "trial", "Your access comes from a trial grant."],
  ["pro", "billing", "active", "Your access is recorded as subscription access."],
  ["free", "billing", "past_due", "Your access is recorded as subscription access."]
])("explains %s %s access without inventing billing details", async (tier, source, status, description) => {
  vi.stubGlobal("fetch", vi.fn(async () => respond({ tier, source, status })));
  renderPlan();
  expect(await screen.findByRole("heading", { name: "Subscription details" })).toBeVisible();
  expect(screen.getByText(description, { exact: false })).toBeVisible();
  expect(screen.getByText(/Self-service billing is not connected yet/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /cancel subscription/i })).toBeNull();
  expect(screen.queryByRole("link", { name: /manage subscription/i })).toBeNull();
});
