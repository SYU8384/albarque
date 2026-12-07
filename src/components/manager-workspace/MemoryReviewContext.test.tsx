import React from "react";
import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { MemoryReviewContext } from "./MemoryReviewContext";
import type { CanonicalMemoryEntry } from "@/lib/types";
describe("memory review comparison", () => {
  it("labels conflicts and exposes current memory and original evidence without trusting HTML", async () => {
    const entry = { reconciliation: { kind: "conflict", reason: "Program names differ.", supersededIds: [],
      targets: [{ id: "old", revision: 2, title: "Program", bodyMd: "Hollin Economics program." }],
      sources: [{ sourceLabel: "Authenticated chat", sourceType: "chat", observedAt: "2026-11-08T10:00:00Z", evidenceQuote: "<script>doSomething()</script>My program is GSPS." }] } } satisfies Pick<CanonicalMemoryEntry, "reconciliation">;
    renderWithIntl(<MemoryReviewContext entry={entry} />);
    expect(screen.getByText(/Conflicting information/)).toBeInTheDocument();
    expect(screen.getByText("Program names differ.")).not.toBeVisible();
    await userEvent.click(screen.getByText("Why this review"));
    expect(screen.getByText("Program names differ.")).toBeVisible();
    await userEvent.click(screen.getByText("Current saved memory"));
    expect(screen.getByText("Hollin Economics program.")).toBeVisible();
    await userEvent.click(screen.getByText("Sources (1)"));
    expect(screen.getByText(/My program is GSPS/)).toBeVisible();
    expect(screen.getByText("2026-11-08")).toHaveAttribute("datetime", "2026-11-08T10:00:00Z");
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText("Proposed memory")).toBeVisible();
  });
});
