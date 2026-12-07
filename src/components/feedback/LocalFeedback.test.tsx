import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { FEEDBACK_MAILTO, FEEDBACK_URL, LocalFeedback, SUPPORT_EMAIL } from "./LocalFeedback";

it("offers an email to support and the public issue tracker without sending anything itself", () => {
  renderWithIntl(<LocalFeedback />);
  const email = screen.getByRole("link", { name: "Email support" });
  expect(email).toHaveAttribute("href", FEEDBACK_MAILTO);
  expect(FEEDBACK_MAILTO.startsWith(`mailto:${SUPPORT_EMAIL}?`)).toBe(true);
  expect(screen.getByText(new RegExp(SUPPORT_EMAIL))).toBeInTheDocument();
  const issues = screen.getByRole("link", { name: "Open GitHub issues" });
  expect(issues).toHaveAttribute("href", FEEDBACK_URL);
  expect(issues).toHaveAttribute("rel", "noopener noreferrer");
  expect(screen.getByText(/GitHub issues are public/)).toBeInTheDocument();
});
