import { expect, it, vi } from "vitest";
import RetiredProposalPolicySettingsPage from "./page";

const redirect = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ redirect }));

it("redirects the retired policy URL to Manager settings", () => {
  RetiredProposalPolicySettingsPage();

  expect(redirect).toHaveBeenCalledWith("/settings/manager");
});
