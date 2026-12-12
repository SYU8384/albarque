import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { RulePreviewResults } from "./RulePreviewResults";

const preview = { id: "preview", status: "succeeded" as const, completed: 24, matched: 24, total: 24, failed: 0 };

describe("RulePreviewResults", () => {
  it("lets the user inspect all 24 returned emails without applying the rule", () => {
    const examples = Array.from({ length: 24 }, (_, i) => ({
      id: String(i), sender: "Professor <teacher@example.org>", subject: "Seminar " + i, receivedAt: "2026-01-13T12:00:00Z"
    }));
    renderWithIntl(<RulePreviewResults preview={{ ...preview, examples }} semantic={false} />, { locale: "en" });
    expect(screen.getByRole("status")).toHaveTextContent("24 recent emails match this rule.");
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show 19 more" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(24);
    expect(screen.getByText("Seminar 23").closest("li")).toHaveTextContent("teacher@example.org");
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.queryByText("Seminar 23")).not.toBeInTheDocument();
  });

  it("distinguishes a bounded AI sample from an empty mailbox", () => {
    renderWithIntl(<RulePreviewResults preview={{ ...preview, matched: 0 }} semantic />, { locale: "en" });
    expect(screen.getByRole("status")).toHaveTextContent("No recent emails match this rule.");
    expect(screen.getByRole("status")).toHaveTextContent("Checked 24 candidates");
    expect(screen.getByText(/Try a broader condition/)).toBeVisible();
  });
});
