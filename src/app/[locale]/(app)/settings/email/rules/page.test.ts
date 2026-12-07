import { expect, it, vi } from "vitest";
import EmailRulesSettingsPage from "./page";

const redirect = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ redirect }));

it("redirects retired Email Rules links to Categories without an Advanced view", () => {
  EmailRulesSettingsPage();

  expect(redirect).toHaveBeenCalledWith("/settings/email/categories");
});
