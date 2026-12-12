import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { NotificationRuleProposal } from "@/lib/email-types";
import { NotificationRuleSuggestion } from "./notification-rule-suggestion";

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("@/lib/product-transport/context", () => ({ useProductTransport: () => ({ mailTriageRules: { saveTriageRuleSet: save } }) }));
vi.mock("@/components/email/CategoryManager", () => ({ invalidateCategoryManagerCache: vi.fn() }));

beforeEach(() => {
  save.mockReset().mockResolvedValue({ ruleSet: { id: "rule" } });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

it("shows the matches and excluded example before saving on explicit approval", async () => {
  const proposal: NotificationRuleProposal = {
    mailbox: "work@example.com", sender: "reports@monitor.example", pattern: "Backup completed",
    groups: [{ conditions: [
      { matchType: "account", matchValue: "mailbox" },
      { matchType: "exact_sender", matchValue: "reports@monitor.example" },
      { matchType: "notification_pattern", matchValue: "backup completed" },
    ] }],
    matches: Array.from({ length: 5 }, (_, index) => ({
      id: String(index), subject: "Backup completed · " + index, receivedAt: "2026-12-12T00:00:00Z",
    })),
    excluded: { id: "failure", subject: "Backup failed · Atlas" },
  };
  render(<NotificationRuleSuggestion proposal={proposal} />);
  fireEvent.click(screen.getByRole("button", { name: "Review suggested rule" }));
  expect(screen.getByRole("link", { name: "Backup failed · Atlas" })).toHaveAttribute("href", "?message=failure");
  fireEvent.click(screen.getByRole("button", { name: "View all 5" }));
  expect(screen.getByRole("link", { name: "Backup completed · 4" })).toBeVisible();
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Approve rule" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Rule approved for future mail.");
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { groups: proposal.groups, target: { kind: "workflow", view: "fyi" } },
    undefined, "Could not approve the rule.",
  );
});
