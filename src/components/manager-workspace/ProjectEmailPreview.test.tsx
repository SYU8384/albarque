import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ProjectEmailButton, ProjectExampleEmailsButton } from "./ProjectEmailPreview";

vi.mock("./EmailSourcePreviewSheet", () => ({ EmailSourcePreviewSheet: () => <p>Email contents</p> }));
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
function backdropClick(dialog: HTMLElement) {
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 100, right: 500, top: 100, bottom: 500 } as DOMRect);
  fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20 });
  fireEvent.click(dialog, { clientX: 20, clientY: 20 });
}
it("closes a project email on backdrop click and restores its trigger", () => {
  renderWithIntl(<ProjectEmailButton id="source" label="Source" />, { locale: "en" });
  const trigger = screen.getByRole("button", { name: "Source" });
  fireEvent.click(trigger);
  backdropClick(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});
it("closes the entire examples window from the reader on backdrop click", () => {
  renderWithIntl(<ProjectExampleEmailsButton examples={[{ id: "example", subject: "Example" }]} />, { locale: "en" });
  fireEvent.click(screen.getByRole("button", { name: /View.*email/i }));
  fireEvent.click(screen.getByRole("button", { name: "Example" }));
  expect(screen.getByText("Email contents")).toBeVisible();
  backdropClick(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});