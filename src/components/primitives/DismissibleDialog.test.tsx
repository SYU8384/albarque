import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DismissibleDialog } from "./DismissibleDialog";

beforeEach(() => vi.stubGlobal("PointerEvent", MouseEvent));
afterEach(() => vi.unstubAllGlobals());
function mount(onCancel?: React.ComponentProps<"dialog">["onCancel"]) {
  const ref = createRef<HTMLDialogElement>();
  const onClose = vi.fn();
  render(<DismissibleDialog ref={ref} open onCancel={onCancel} onClose={onClose}><button>Inside</button></DismissibleDialog>);
  const dialog = ref.current!;
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 100, right: 500, top: 100, bottom: 500 } as DOMRect);
  dialog.close = vi.fn(() => { dialog.removeAttribute("open"); fireEvent(dialog, new Event("close")); });
  return { dialog, onClose };
}
function clickOutside(dialog: HTMLDialogElement) {
  fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20, button: 0 });
  fireEvent.click(dialog, { clientX: 20, clientY: 20 });
}
it("uses the native cancel and close lifecycle and forwards the dialog ref", () => {
  const cancel = vi.fn();
  const { dialog, onClose } = mount(cancel);
  clickOutside(dialog);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(dialog.close).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});
it("respects cancellation guards such as unsaved edits and active submissions", () => {
  const cancel = vi.fn(event => event.preventDefault());
  const { dialog } = mount(cancel);
  clickOutside(dialog);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(dialog.close).not.toHaveBeenCalled();
});
it("keeps content clicks and blank dialog padding open", () => {
  const { dialog } = mount();
  fireEvent.pointerDown(screen.getByRole("button"));
  fireEvent.click(screen.getByRole("button"));
  fireEvent.pointerDown(dialog, { clientX: 150, clientY: 150 });
  fireEvent.click(dialog, { clientX: 150, clientY: 150 });
  expect(dialog.close).not.toHaveBeenCalled();
});
it("does not close after dragging from inside to outside or outside to inside", () => {
  const { dialog } = mount();
  fireEvent.pointerDown(dialog, { clientX: 150, clientY: 150 });
  fireEvent.click(dialog, { clientX: 20, clientY: 20 });
  fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20 });
  fireEvent.click(dialog, { clientX: 150, clientY: 150 });
  expect(dialog.close).not.toHaveBeenCalled();
});
it("clears a cancelled pointer and ignores right clicks", () => {
  const { dialog } = mount();
  fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20 });
  fireEvent.pointerCancel(dialog);
  fireEvent.click(dialog, { clientX: 20, clientY: 20 });
  fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20, button: 2 });
  fireEvent.click(dialog, { clientX: 20, clientY: 20 });
  expect(dialog.close).not.toHaveBeenCalled();
});
it("dismisses only the nested dialog", () => {
  const parent = vi.fn(event => event.preventDefault()), child = vi.fn(event => event.preventDefault());
  render(<DismissibleDialog open aria-label="Parent" onCancel={parent}>
    <DismissibleDialog open aria-label="Child" onCancel={child}>Child contents</DismissibleDialog>
  </DismissibleDialog>);
  const dialog = screen.getByRole("dialog", { name: "Child" }) as HTMLDialogElement;
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 100, right: 500, top: 100, bottom: 500 } as DOMRect);
  clickOutside(dialog);
  expect(child).toHaveBeenCalledTimes(1);
  expect(parent).not.toHaveBeenCalled();
});
it("allows a window to dismiss completely while Escape retains its drill-down behavior", () => {
  const dismiss = vi.fn(), cancel = vi.fn(event => event.preventDefault());
  render(<DismissibleDialog open onDismiss={dismiss} onCancel={cancel} />);
  const dialog = screen.getByRole("dialog") as HTMLDialogElement;
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({ left: 100, right: 500, top: 100, bottom: 500 } as DOMRect);
  clickOutside(dialog);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
});