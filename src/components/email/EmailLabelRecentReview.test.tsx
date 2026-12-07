import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EmailLabelRecentReview } from "./EmailLabelRecentReview";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

const label = {
  id: "label-1",
  slug: "github",
  name: "Github",
  kind: "custom",
  description: "",
  routingInstructions: "Github mail",
  counterexamples: "",
  applicationMode: "auto",
  status: "active",
  createdBy: "user",
  isPinned: false,
  isHidden: false
} as never;

const previewBody = {
  preview: {
    scanned: 30,
    matched: 2,
    definition: "Mail from github.com",
    boundedTo: { days: 30 },
    messages: [
      { id: "msg-1", sender: "noreply@github.com", subject: "PR review", receivedAt: "2026-07-30T00:00:00.000Z", snippet: "..." },
      { id: "msg-2", sender: "alerts@github.com", subject: "CI failed", receivedAt: "2026-07-30T00:00:00.000Z", snippet: "..." }
    ]
  }
};

describe("EmailLabelRecentReview", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("selects every matched message by default after review so the user only clicks apply once", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(previewBody), { status: 200 }));

    renderWithIntl(<EmailLabelRecentReview label={label} />, { locale: "en" });

    fireEvent.click(screen.getByRole("button", { name: /review/i }));

    await waitFor(() => {
      expect(screen.getByText(/Apply to/i)).toBeInTheDocument();
    });

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((checkbox) => checkbox.checked)).toBe(true);
  });

  it("removes confirmed applications from the review queue and shows completion", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(previewBody), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { applied: 2, appliedMessageIds: ["msg-1", "msg-2"], skipped: 0 } }), { status: 200 }));

    renderWithIntl(<EmailLabelRecentReview label={label} />, { locale: "en" });

    fireEvent.click(screen.getByRole("button", { name: /review/i }));
    await screen.findByRole("button", { name: "Apply to 2 emails" });
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 emails" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("All selected emails processed."));
    expect(screen.getByText("0 of 30 recent emails already match")).toBeInTheDocument();
    expect(screen.queryByText("PR review")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Apply to/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Applied 2 emails.");
  });

  it("keeps skipped messages selected and reviewable", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(previewBody), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { applied: 1, appliedMessageIds: ["msg-1"], skipped: 1 } }), { status: 200 }));

    renderWithIntl(<EmailLabelRecentReview label={label} />, { locale: "en" });

    fireEvent.click(screen.getByRole("button", { name: /review/i }));
    await screen.findByRole("button", { name: "Apply to 2 emails" });
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 emails" }));

    await waitFor(() => expect(screen.queryByText("PR review")).not.toBeInTheDocument());
    expect(screen.getByText(/CI failed/)).toBeInTheDocument();
    expect(screen.getByText("1 of 30 recent emails already match")).toBeInTheDocument();
    expect((screen.getAllByRole("checkbox") as HTMLInputElement[]).every((checkbox) => checkbox.checked)).toBe(true);
    expect(screen.getByRole("button", { name: "Apply to 1 email" })).toBeEnabled();
  });

  it("renders the auto-apply hint so the user knows future mail matches without review", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify(previewBody), { status: 200 }));

    renderWithIntl(<EmailLabelRecentReview label={label} />, { locale: "en" });

    expect(screen.getByText(/Albarque reviews the last 30 days/i)).toBeInTheDocument();
  });
});