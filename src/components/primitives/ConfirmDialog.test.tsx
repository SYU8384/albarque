import { NextIntlClientProvider } from "next-intl";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);
function dialog(open: boolean, onClose: () => void) {
  return <NextIntlClientProvider locale="en" messages={messages}>
    <ConfirmDialog open={open} title="Test dialog" onClose={onClose} actions={null}>
      <input aria-label="Draft" />
    </ConfirmDialog>
  </NextIntlClientProvider>;
}

it("preserves typing focus on callback changes, uses the latest dismissal guard, and restores focus only on close", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const initial = vi.fn(), guarded = vi.fn(), latest = vi.fn();
  const view = render(dialog(true, initial));
  expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  const input = screen.getByRole("textbox");
  input.focus();
  view.rerender(dialog(true, guarded));
  expect(input).toHaveFocus();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(guarded).toHaveBeenCalledOnce();
  expect(initial).not.toHaveBeenCalled();
  expect(input).toHaveFocus();
  view.rerender(dialog(true, latest));
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.mouseDown(screen.getByRole("presentation"));
  fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(latest).toHaveBeenCalledTimes(3);
  view.rerender(dialog(false, latest));
  expect(opener).toHaveFocus();
  latest.mockClear();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(latest).not.toHaveBeenCalled();
  view.rerender(dialog(true, latest));
  expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  view.unmount();
  expect(opener).toHaveFocus();
  opener.remove();
});