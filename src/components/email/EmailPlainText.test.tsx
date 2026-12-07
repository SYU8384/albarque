import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmailPlainText } from "./EmailPlainText";

describe("EmailPlainText", () => {
  it("keeps a long plain-text ticket URL visible and tappable", () => {
    const ticketUrl = "https://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890";

    render(<EmailPlainText text={`Your ticket is here:\n${ticketUrl}`} />);

    const link = screen.getByRole("link", { name: ticketUrl });
    expect(link).toHaveAttribute("href", ticketUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("keeps sentence punctuation outside the linked URL", () => {
    render(<EmailPlainText text="Open https://tickets.example.jp/entry/123。" />);

    expect(screen.getByRole("link", { name: "https://tickets.example.jp/entry/123" })).toHaveAttribute(
      "href",
      "https://tickets.example.jp/entry/123",
    );
    expect(screen.getByText(/。$/)).toBeInTheDocument();
  });
});
