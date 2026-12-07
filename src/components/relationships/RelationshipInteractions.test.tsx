import React from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { RelationshipInteractions } from "./RelationshipInteractions";

vi.mock("@/components/manager-workspace/EmailSourcePreviewSheet", () => ({
  EmailSourcePreviewSheet: ({ emailId, onBack }: { emailId: string; onBack: () => void }) => (
    <aside role="dialog" aria-label={emailId}><button onClick={onBack}>Close email</button></aside>
  ),
}));

it("shows the full summary per conversation and opens a related email without collapsing it", async () => {
  renderWithIntl(<RelationshipInteractions emails={[
    { id: "reply", interactionKey: "thread", sender: "Sender", subject: "Re: Adviser application", receivedAt: "2026-09-09T12:00:00Z", aiSummary: "Matsuda followed up about the adviser application. A second sentence stays visible." },
    { id: "original", interactionKey: "thread", sender: "Sender", subject: "Adviser application", receivedAt: "2026-09-08T12:00:00Z" },
    { id: "unsummarized", sender: "Office", subject: "Seminar House", receivedAt: "2026-07-24T12:00:00Z", summary: "Fallback summary" },
  ]} />);
  const row = screen.getByText("Matsuda followed up about the adviser application. A second sentence stays visible.").closest("details")!;
  expect(row).not.toHaveAttribute("open");
  expect(screen.queryByText(/Fallback summary/)).not.toBeInTheDocument();
  fireEvent.click(row.querySelector("summary")!);
  expect(row).toHaveAttribute("open");
  expect(within(row).getByText("2 related emails")).toBeVisible();
  fireEvent.click(within(row).getByRole("button", { name: /Re: Adviser application/ }));
  const email = await screen.findByRole("dialog", { name: "reply" });
  fireEvent.click(within(email).getByRole("button", { name: "Close email" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(row).toHaveAttribute("open");
  expect(screen.getByText("Emails without a summary").closest("details")).not.toHaveAttribute("open");
});
