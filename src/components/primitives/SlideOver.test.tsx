import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { SlideOver } from "./SlideOver";

vi.mock("react-dom", async () => {
  const actual = await vi.importActual<typeof import("react-dom")>("react-dom");
  return {
    ...actual,
    createPortal: (node: React.ReactNode) => node
  };
});

describe("SlideOver", () => {
  it("renders nothing when closed", () => {
    renderWithIntl(
      <SlideOver open={false} title="Hidden" onClose={() => undefined}>
        body
      </SlideOver>,
      { locale: "en" }
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders title and body when open", () => {
    renderWithIntl(
      <SlideOver open title="Release notes" onClose={() => undefined}>
        <p>first entry</p>
      </SlideOver>,
      { locale: "en" }
    );
    expect(screen.getByRole("dialog", { name: "Release notes" })).toBeInTheDocument();
    expect(screen.getByText("first entry")).toBeInTheDocument();
  });

  it("closes on backdrop click and on Escape", async () => {
    const onClose = vi.fn();
    renderWithIntl(
      <SlideOver open title="Notes" onClose={onClose}>
        body
      </SlideOver>,
      { locale: "en" }
    );
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("traps Tab focus within the panel and re-enters when focus is outside", () => {
    renderWithIntl(
      <SlideOver open title="Notes" onClose={() => undefined}>
        <button type="button">First action</button>
        <a href="#x">Middle link</a>
        <button type="button">Last action</button>
      </SlideOver>,
      { locale: "en" }
    );
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByRole("button", { name: "Last action" });
    const panel = screen.getByRole("dialog");

    expect(document.activeElement).toBe(panel);
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    panel.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    close.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.appendChild(outside);
    outside.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    outside.remove();
  });
});
