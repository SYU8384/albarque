import { expect, it, vi } from "vitest";
import LegacyProposalPolicySettingsPage from "./page";

const redirect = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ redirect }));

it("redirects the legacy nested policy URL to Manager settings", () => {
  LegacyProposalPolicySettingsPage();

  expect(redirect).toHaveBeenCalledWith("/settings/manager");
});
